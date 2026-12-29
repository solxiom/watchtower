/** Production wiring of lane auto-advance from an already validated preflight result. */
import {parseLaneAdvanceConfig, type LaneAdvanceConfig} from '../../../parsing/index.js';
import {LaneConfigProjectionReader} from '../../../read/index.js';
import {RuntimeCatalog} from '../../../runtime/index.js';
import {createDispatchAuthorizer} from '../authorize/DispatchAuthorizationService.js';
import type {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';
import {findDispatchDrift, loadDispatchPack} from '../dispatch/watchDispatchPack.js';
import {readDispatchPhase} from '../dispatch/watchDispatchState.js';
import {laneBindings, laneRepositories} from '../dispatch/watchLaneBindings.js';
import {UnpublishedAccepts} from '../accept/unpublishedAccepts.js';
import {verifiedAcceptedTargets} from '../watchJournalReaders.js';
import {WatchReadySetProjection} from '../WatchReadySetProjection.js';
import type {WatchPreflightResult} from '../WatchPreflight.js';
import {AdvancePreparation} from './AdvancePreparation.js';
import {readAdvancePause} from './advancePause.js';
import {launchHold} from './launchHold.js';
import {LaneAdvanceStage} from './LaneAdvanceStage.js';

/** The dispatcher's own check, so that no launch depends on what the stage decided earlier in the pass. */
export function laneLaunchHold(preflight: WatchPreflightResult): () => WatchDispatchRefusal | null {
    return () => launchHold({config: () => laneAdvanceConfig(preflight), pause: () => readAdvancePause(preflight.lane.laneDir)});
}

function laneAdvanceConfig({lane}: WatchPreflightResult): LaneAdvanceConfig {
    return parseLaneAdvanceConfig(new LaneConfigProjectionReader().read(lane.laneDir, lane.controlHome, lane.manifest).config);
}

export function createLaneAdvance(preflight: WatchPreflightResult, {apply}: {readonly apply: boolean}): LaneAdvanceStage {
    const {lane, indexId} = preflight;
    const {laneDir} = lane;
    const catalog = new RuntimeCatalog();
    const pause = () => readAdvancePause(laneDir);
    const unpublished = new UnpublishedAccepts(laneDir, () => laneRepositories(preflight));
    const config = () => {
        const current = laneAdvanceConfig(preflight);
        // A dry run answers what the lane would do once it is turned on.
        return apply ? current : {...current, enabled: true};
    };
    return new LaneAdvanceStage({
        config,
        pause,
        unpublished: () => unpublished.read(),
        hasAcceptedBatch: () => verifiedAcceptedTargets(laneDir).size > 0,
        phase: (batchId) => readDispatchPhase(laneDir, batchId),
        preparation: new AdvancePreparation({
            laneDir, apply, pause, config, readySet: new WatchReadySetProjection({laneId: lane.laneId, laneDir, indexId}), packRepositoryRoot: () => laneBindings(preflight).packRepositoryRoot,
            authorizer: async () => await createDispatchAuthorizer(preflight, catalog),
            drift: async (batchId) => await findDispatchDrift({
                pack: await loadDispatchPack(laneDir, indexId), batchId, acceptedBatchIds: verifiedAcceptedTargets(laneDir), ...laneBindings(preflight)
            })
        })
    });
}
