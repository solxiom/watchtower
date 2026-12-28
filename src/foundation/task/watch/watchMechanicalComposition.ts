/**
 * Production composition of the foreground mechanical loop from an already
 * validated preflight result. Nothing is rediscovered: the lane, runtime root,
 * and index generation are exactly the ones preflight proved.
 */
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import type {LaneRuntimeBaseEnvironment, LaneRuntimeContext} from '../../../contracts/taskRuntime.js';
import {readRepositoryBindings} from '../../bindings/index.js';
import {IndexStore} from '../../index/index.js';
import {buildLaneFilePath} from '../../paths/index.js';
import {LaneConfigProjectionReader, LaneInstallIdentityReader} from '../../read/index.js';
import {RuntimeCatalog} from '../../runtime/index.js';
import {NirvanaLaneTaskRunner} from '../runtime/index.js';
import {WatchDispatcher, type DispatchLaneBindings} from './dispatch/WatchDispatcher.js';
import {lanePinnedDispatchRuntime} from './dispatch/watchDispatchLaunch.js';
import {loadDispatchPack} from './dispatch/watchDispatchPack.js';
import {WatchDispatchRefusal} from './dispatch/watchDispatchContracts.js';
import {ForegroundWatchMechanicalCycle} from './ForegroundWatchMechanicalCycle.js';
import {WatchMechanicalLoop} from './WatchMechanicalLoop.js';
import type {WatchPreflightResult} from './WatchPreflight.js';
import {WatchReadySetProjection} from './WatchReadySetProjection.js';

export function createWatchMechanicalLoop(
    preflight: WatchPreflightResult, baseEnvironment: LaneRuntimeBaseEnvironment
): WatchMechanicalLoop {
    const catalog = new RuntimeCatalog();
    const {lane, indexId} = preflight;
    const clock = {now: () => new Date()};
    const runner = new NirvanaLaneTaskRunner({runtimeRoots: {resolveRuntimeRoot: (version) => catalog.getRuntimeRoot(version)}});
    return new WatchMechanicalLoop(new ForegroundWatchMechanicalCycle({
        context: () => runtimeContext(preflight, catalog, baseEnvironment),
        packRevision: pinnedPackSeal(lane.laneDir, indexId),
        runner,
        readySet: new WatchReadySetProjection({laneId: lane.laneId, laneDir: lane.laneDir, indexId}),
        dispatcher: new WatchDispatcher({
            pack: () => loadDispatchPack(lane.laneDir, indexId), bindings: () => laneBindings(preflight),
            runtime: lanePinnedDispatchRuntime, runner, clock, ids: {nextEventId: () => randomUUID()}
        }),
        clock,
        ids: {nextTriggerId: () => randomUUID(), nextCycleId: () => randomUUID()}
    }));
}

function runtimeContext(
    {lane, runtimeRoot, runtimeVersion}: WatchPreflightResult, catalog: RuntimeCatalog,
    baseEnvironment: LaneRuntimeBaseEnvironment
): LaneRuntimeContext {
    const {knowledgeVersion} = new LaneInstallIdentityReader().read(lane.laneDir);
    return Object.freeze({
        workspace: lane.controlHome, laneId: lane.laneId, initiativeId: lane.initiativeId, laneSlug: lane.slug,
        laneDir: lane.laneDir, homeRepositoryId: lane.manifest.controlHomeRepository,
        repositoriesFile: buildLaneFilePath(lane.laneDir, 'repositories.local.json'),
        runtimeRoot, runtimeVersion, knowledgeRoot: catalog.getKnowledgeRoot(knowledgeVersion), baseEnvironment
    });
}

/** Read per dispatch, so a moved or rebound checkout is never launched into from memory. */
function laneBindings({lane}: WatchPreflightResult): DispatchLaneBindings {
    const checkouts = new Map(readRepositoryBindings(
        buildLaneFilePath(lane.laneDir, 'repositories.local.json'), lane.manifest.repositories
    ).map(({id, path}) => [id, path]));
    const pack = lane.manifest.implementationPack;
    const packRepositoryRoot = pack === undefined ? undefined : checkouts.get(pack.repository);
    if (pack === undefined || packRepositoryRoot === undefined) {
        throw new WatchDispatchRefusal('WATCH_DISPATCH_TARGET_INVALID', 'The lane binds no implementation-pack repository.');
    }
    const {TMUX_PREFIX: tmuxPrefix} = new LaneConfigProjectionReader().read(lane.laneDir, lane.controlHome, lane.manifest).config;
    return {tmuxPrefix, checkouts, packRepositoryRoot, packPath: pack.path, packRoot: join(packRepositoryRoot, pack.path)};
}

/** The seal of the pinned generation, read once: a generation never changes its seal. */
function pinnedPackSeal(laneDir: string, indexId: string): () => Promise<string> {
    let seal: string | null = null;
    return async () => {
        if (seal !== null) return seal;
        const store = await IndexStore.openIndex(buildLaneFilePath(laneDir, join('coordinator', 'index', 'pack', indexId)));
        try {
            seal = store.identity.packSealId;
            return seal;
        } finally {
            await store.close();
        }
    };
}
