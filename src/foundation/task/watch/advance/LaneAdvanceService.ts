/**
 * `wt lane advance`: an operator pauses, resumes, or inspects auto-advance.
 *
 * Pausing needs only the lane, so it works while its runtime or index is broken.
 */
import type {JsonObject} from '../../../../contracts/types.js';
import {RelevantLaneDiscovery, selectLane} from '../../../discovery/index.js';
import {parseLaneAdvanceConfig} from '../../../parsing/index.js';
import {LaneConfigProjectionReader} from '../../../read/index.js';
import {WatchPreflight, type WatchPreflightQuery} from '../WatchPreflight.js';
import {WatchReadySetProjection} from '../WatchReadySetProjection.js';
import {clearAdvancePause, readAdvancePause, writeAdvancePause} from './advancePause.js';
import {createLaneAdvance} from './laneAdvanceComposition.js';

export type LaneAdvanceRequest =
    | {readonly form: 'pause'; readonly reason: string}
    | {readonly form: 'resume' | 'status' | 'dry-run'};

export class LaneAdvanceService {
    constructor(
        private readonly discovery: Pick<RelevantLaneDiscovery, 'discover'> = new RelevantLaneDiscovery(),
        private readonly preflight: Pick<WatchPreflight, 'run'> = new WatchPreflight(),
        private readonly clock: {now(): Date} = {now: () => new Date()}
    ) {}

    async run(query: WatchPreflightQuery, request: LaneAdvanceRequest): Promise<JsonObject> {
        const lane = selectLane(this.discovery.discover(query).lanes, query);
        const {laneDir, laneId, slug} = lane;
        const head = {schemaVersion: 1, laneId, lane: slug};
        if (request.form === 'pause') return {...head, paused: {...writeAdvancePause(laneDir, request.reason, this.clock.now())}};
        if (request.form === 'resume') {
            const changed = readAdvancePause(laneDir) !== null;
            clearAdvancePause(laneDir);
            return {...head, paused: null, changed};
        }
        const settings = {...parseLaneAdvanceConfig(new LaneConfigProjectionReader().read(laneDir, lane.controlHome, lane.manifest).config)};
        const paused = readAdvancePause(laneDir);
        const verified = await this.preflight.run(query);
        const ready = await new WatchReadySetProjection({laneId, laneDir, indexId: verified.indexId}).project();
        const state = {
            ...head, settings, paused: paused === null ? null : {...paused},
            readySet: {classification: ready.classification, candidateBatchIds: [...ready.candidateBatchIds], inFlight: [...ready.inFlight]}
        };
        if (request.form === 'status') return state;
        const {report, mayDispatch} = await createLaneAdvance(verified, {apply: false}).prepare({polled: true, ready, accepts: []});
        return {...state, applied: false, wouldOfferDispatch: mayDispatch && ready.classification === 'unique',
            advance: report === null ? null : JSON.parse(JSON.stringify(report)) as JsonObject};
    }
}
