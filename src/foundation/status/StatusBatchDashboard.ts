import type {LaneStatusV1, StatusWarningCode, WorkerEventRecord} from '../../contracts/index.js';
import type {DispatchEdge} from '../../contracts/watchDispatchEdges.js';
import {StatusActiveBatch} from './StatusActiveBatch.js';
import {StatusBatchRollup, type StatusRolledBatch} from './StatusBatchRollup.js';
import {StatusBatchWorkers} from './StatusBatchWorkers.js';
import {isUnresolved} from '../scheduling/index.js';
import {unavailableBatchEvidence, type StatusBatchEvidenceSource} from './statusBatchEvidence.js';
import type {StatusLane} from './statusLaneTypes.js';

export interface StatusBatchDashboardInput {
    readonly lane: StatusLane;
    readonly prefix: string | null;
    readonly declaredBatch: string | null;
    readonly events: readonly WorkerEventRecord[];
    readonly sessionNames: readonly string[] | null;
    readonly edges: readonly DispatchEdge[];
}

export type StatusBatchDashboardResult = Pick<LaneStatusV1, 'batchProgress' | 'activeBatch' | 'batchWorkers' | 'batches'>;

/** Composes the pack rollup, the active batch, and the managed workers from one evidence read. */
export class StatusBatchDashboard {
    private readonly rollup = new StatusBatchRollup();
    private readonly active = new StatusActiveBatch();
    private readonly workers = new StatusBatchWorkers();

    constructor(private readonly source: StatusBatchEvidenceSource = unavailableBatchEvidence) {}

    async project(input: StatusBatchDashboardInput, warnings: StatusWarningCode[]): Promise<StatusBatchDashboardResult> {
        const {lane, prefix, declaredBatch, events, sessionNames, edges} = input;
        const evidence = await this.source.read(lane);
        const {rows, progress, views} = this.rollup.project({laneId: lane.laneId, evidence, events, declaredBatch});
        const batchWorkers = this.workers.project({prefix, rows, evidence, edges, sessionNames, handoffs: latestHandoffs(lane.laneId, events)});
        const activeBatch = this.active.project(rows, declaredBatch, batchWorkers);
        if (evidence.graph === null) warnings.push('PACK_INDEX_UNAVAILABLE');
        if (evidence.effects === null) warnings.push('EFFECT_JOURNAL_UNAVAILABLE');
        if (rows.some(hasUnresolvedLaunch)) warnings.push('DISPATCH_UNRESOLVED');
        if (sessionNames !== null && batchWorkers.some(({present}) => present === null)) {
            warnings.push('TMUX_OBSERVATION_PARTIAL');
        }
        if (activeBatch?.phase === 'dispatched' && activeBatch.workerPresent === false) warnings.push('WORKER_SESSION_MISSING');
        return {batchProgress: progress, activeBatch, batchWorkers, batches: views};
    }
}

function latestHandoffs(laneId: string, events: readonly WorkerEventRecord[]): ReadonlyMap<string, string> {
    return new Map(events.flatMap(({laneId: owner, type, eventId, payload: {role, batch}}) =>
        owner === laneId && type === 'handoff' && role === 'implementer' && typeof batch === 'string' ? [[batch, eventId] as const] : []));
}

function hasUnresolvedLaunch({phase, launch}: StatusRolledBatch): boolean {
    return phase !== 'accepted' && isUnresolved(launch);
}
