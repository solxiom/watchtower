/** Production wiring of lane auto-advance from an already validated preflight result. */
import {parseLaneAdvanceConfig} from '../../../parsing/index.js';
import {LaneConfigProjectionReader} from '../../../read/index.js';
import {RuntimeCatalog} from '../../../runtime/index.js';
import {createDispatchAuthorizer} from '../authorize/DispatchAuthorizationService.js';
import {findDispatchDrift, loadDispatchPack} from '../dispatch/watchDispatchPack.js';
import {readDispatchPhase} from '../dispatch/watchDispatchState.js';
import {laneBindings} from '../dispatch/watchLaneBindings.js';
import {verifiedAcceptedTargets} from '../watchJournalReaders.js';
import type {WatchPreflightResult} from '../WatchPreflight.js';
import {AdvancePreparation} from './AdvancePreparation.js';
import {readAdvancePause} from './advancePause.js';
import {LaneAdvanceStage} from './LaneAdvanceStage.js';

export function createLaneAdvance(preflight: WatchPreflightResult, {apply}: {readonly apply: boolean}): LaneAdvanceStage {
    const {lane, indexId} = preflight;
    const {laneDir} = lane;
    const catalog = new RuntimeCatalog();
    return new LaneAdvanceStage({
        config: () => {
            const config = parseLaneAdvanceConfig(new LaneConfigProjectionReader().read(laneDir, lane.controlHome, lane.manifest).config);
            // A dry run answers what the lane would do once it is turned on.
            return apply ? config : {...config, enabled: true};
        },
        pause: () => readAdvancePause(laneDir),
        hasAcceptedBatch: () => verifiedAcceptedTargets(laneDir).size > 0,
        phase: (batchId) => readDispatchPhase(laneDir, batchId),
        preparation: new AdvancePreparation({
            laneDir, apply, packRepositoryRoot: () => laneBindings(preflight).packRepositoryRoot,
            authorizer: async () => await createDispatchAuthorizer(preflight, catalog),
            drift: async (batchId) => await findDispatchDrift({
                pack: await loadDispatchPack(laneDir, indexId), batchId, acceptedBatchIds: verifiedAcceptedTargets(laneDir), ...laneBindings(preflight)
            })
        })
    });
}
