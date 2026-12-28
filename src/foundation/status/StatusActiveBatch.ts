import type {StatusActiveBatchView, StatusBatchPhase, StatusBatchWorker} from '../../contracts/index.js';
import {isUnresolved} from './statusBatchEvidence.js';
import type {StatusRolledBatch} from './StatusBatchRollup.js';

const IN_FLIGHT: ReadonlySet<StatusBatchPhase> = new Set<StatusBatchPhase>(['dispatched', 'handoff', 'review', 'blocked']);

/**
 * Chooses the one batch an operator should look at. Journaled work outranks the
 * lane-state declaration, which the mechanical watcher does not maintain; the
 * declaration decides between several in-flight batches and stands alone when
 * nothing has been launched.
 */
export class StatusActiveBatch {
    project(rows: readonly StatusRolledBatch[], declaredBatch: string | null,
        workers: readonly StatusBatchWorker[]): StatusActiveBatchView | null {
        const declared = rows.find(({batchId}) => batchId === declaredBatch);
        const inFlight = rows.filter(row => IN_FLIGHT.has(row.phase) || row.phase !== 'accepted' && isUnresolved(row.launch));
        const active = declared !== undefined && inFlight.includes(declared) ? declared
            : newest(inFlight) ?? (declared?.phase === 'accepted' ? undefined : declared);
        if (active === undefined) return null;
        const worker = primaryWorker(active.batchId, active.phase, workers);
        return {
            batchId: active.batchId, title: active.title, phase: active.phase,
            session: worker?.session ?? null, workerPresent: worker?.present ?? null, sinceEventId: active.sinceEventId,
            readyNext: rows.filter(({batchId, phase}) => phase === 'ready' && batchId !== active.batchId)
                .map(({batchId}) => batchId)
        };
    }
}

function newest(rows: readonly StatusRolledBatch[]): StatusRolledBatch | undefined {
    return rows.reduce<StatusRolledBatch | undefined>((latest, row) =>
        latest === undefined || startedAt(row) > startedAt(latest) ? row : latest, undefined);
}

function startedAt({sinceAt}: StatusRolledBatch): number {
    return sinceAt === null ? Number.NEGATIVE_INFINITY : Date.parse(sinceAt);
}

function primaryWorker(
    batchId: string, phase: StatusBatchPhase, workers: readonly StatusBatchWorker[]
): StatusBatchWorker | undefined {
    const forBatch = workers.filter((worker) => worker.batchId === batchId);
    if (phase === 'handoff' || phase === 'review') {
        return forBatch.find(({role}) => role === 'reviewer') ?? forBatch.find(({role}) => role === 'implementer');
    }
    return forBatch.find(({role}) => role === 'implementer');
}
