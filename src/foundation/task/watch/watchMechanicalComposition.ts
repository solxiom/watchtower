/**
 * Production composition of the foreground mechanical loop from an already
 * validated preflight result. Nothing is rediscovered: the lane, runtime root,
 * and index generation are exactly the ones preflight proved.
 */
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import type {LaneRuntimeBaseEnvironment, LaneRuntimeContext} from '../../../contracts/taskRuntime.js';
import {IndexStore} from '../../index/index.js';
import {buildLaneFilePath} from '../../paths/index.js';
import {LaneInstallIdentityReader} from '../../read/index.js';
import {RuntimeCatalog} from '../../runtime/index.js';
import {NirvanaLaneTaskRunner} from '../runtime/index.js';
import {ForegroundWatchMechanicalCycle} from './ForegroundWatchMechanicalCycle.js';
import {WatchMechanicalLoop} from './WatchMechanicalLoop.js';
import type {WatchPreflightResult} from './WatchPreflight.js';
import {WatchReadySetProjection} from './WatchReadySetProjection.js';

export function createWatchMechanicalLoop(
    preflight: WatchPreflightResult, baseEnvironment: LaneRuntimeBaseEnvironment
): WatchMechanicalLoop {
    const catalog = new RuntimeCatalog();
    const {lane, indexId} = preflight;
    return new WatchMechanicalLoop(new ForegroundWatchMechanicalCycle({
        context: () => runtimeContext(preflight, catalog, baseEnvironment),
        packRevision: pinnedPackSeal(lane.laneDir, indexId),
        runner: new NirvanaLaneTaskRunner({runtimeRoots: {resolveRuntimeRoot: (version) => catalog.getRuntimeRoot(version)}}),
        readySet: new WatchReadySetProjection({laneId: lane.laneId, laneDir: lane.laneDir, indexId}),
        clock: {now: () => new Date()},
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
