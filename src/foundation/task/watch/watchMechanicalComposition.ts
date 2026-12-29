/**
 * Production composition of the foreground mechanical loop from an already
 * validated preflight result. Nothing is rediscovered: the lane, runtime root,
 * and index generation are exactly the ones preflight proved.
 */
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import type {LaneRuntimeBaseEnvironment} from '../../../contracts/taskRuntime.js';
import {IndexStore} from '../../index/index.js';
import {buildLaneFilePath} from '../../paths/index.js';
import {RuntimeCatalog} from '../../runtime/index.js';
import {NirvanaLaneTaskRunner} from '../runtime/index.js';
import {publishesWithoutPrompt} from '../../parsing/index.js';
import {LaneConfigProjectionReader} from '../../read/index.js';
import {WatchAcceptApplier} from './accept/WatchAcceptApplier.js';
import {createLaneAdvance, laneLaunchHold} from './advance/laneAdvanceComposition.js';
import {WatchDispatcher} from './dispatch/WatchDispatcher.js';
import {lanePinnedDispatchRuntime} from './dispatch/watchDispatchLaunch.js';
import {loadDispatchPack} from './dispatch/watchDispatchPack.js';
import {laneBindings, laneRepositories, runtimeContext} from './dispatch/watchLaneBindings.js';
import {ForegroundWatchMechanicalCycle} from './ForegroundWatchMechanicalCycle.js';
import {createWatchLaneObserver} from './observe/watchObserveComposition.js';
import type {WatchMechanics} from './WatchAttachment.js';
import {createWatchEscalation} from './watchEscalation.js';
import {WatchMechanicalLoop} from './WatchMechanicalLoop.js';
import type {WatchPreflightResult} from './WatchPreflight.js';
import {WatchReviewAutoLauncher} from './review/WatchReviewAutoLauncher.js';
import {WatchReadySetProjection} from './WatchReadySetProjection.js';

export function createWatchMechanicalLoop(
    preflight: WatchPreflightResult, baseEnvironment: LaneRuntimeBaseEnvironment, sshAuthSock?: string
): WatchMechanics {
    const catalog = new RuntimeCatalog();
    const {lane, indexId} = preflight;
    const clock = {now: () => new Date()};
    const runner = new NirvanaLaneTaskRunner({runtimeRoots: {resolveRuntimeRoot: (version) => catalog.getRuntimeRoot(version)}});
    const effects = {
        pack: () => loadDispatchPack(lane.laneDir, indexId), bindings: () => laneBindings(preflight),
        runtime: lanePinnedDispatchRuntime, runner, clock, ids: {nextEventId: () => randomUUID()}
    };
    const readySet = new WatchReadySetProjection({laneId: lane.laneId, laneDir: lane.laneDir, indexId});
    const laneConfig = () => new LaneConfigProjectionReader().read(lane.laneDir, lane.controlHome, lane.manifest).config;
    const observer = createWatchLaneObserver(preflight, baseEnvironment, createWatchEscalation(lane));
    const loop = new WatchMechanicalLoop(new ForegroundWatchMechanicalCycle({
        context: () => runtimeContext(preflight, catalog, baseEnvironment),
        packRevision: pinnedPackSeal(lane.laneDir, indexId),
        runner,
        readySet,
        acceptor: new WatchAcceptApplier({
            ...effects, repositories: () => laneRepositories(preflight),
            publication: {sshAuthSock, nonInteractive: () => publishesWithoutPrompt(laneConfig())}
        }),
        advance: createLaneAdvance(preflight, {apply: true}),
        dispatcher: new WatchDispatcher({...effects, readySet, hold: laneLaunchHold(preflight)}),
        reviewLauncher: new WatchReviewAutoLauncher({
            pack: effects.pack, bindings: effects.bindings, runtime: effects.runtime, runner: effects.runner,
            clock: effects.clock, ids: effects.ids
        }),
        clock,
        ids: {nextTriggerId: () => randomUUID(), nextCycleId: () => randomUUID()},
        observer
    }));
    return {start: (sink) => {
        const stopObserver = observer.start(sink);
        const stopLoop = loop.start(sink);
        return async () => { await Promise.all([stopLoop(), stopObserver()]); };
    }};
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
