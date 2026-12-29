import type {WorkerEventRecord} from '../../../../contracts/events.js';
import {readWorkerEventJournal} from '../../../gitAcceptance/index.js';
import {nodeEffectFileSystem} from '../../../effect/index.js';

export interface ReviewHandoffCandidate {
    readonly batchId: string;
    readonly handoffEventId: string;
    /** The session that handed off. */
    readonly implementerSession: string;
}

/** Batches whose latest implementer verdict is `handoff` and have no governing reviewer accept/reject after it. */
export function batchesAwaitingReview(laneDir: string, laneId: string): readonly ReviewHandoffCandidate[] {
    const records = readWorkerEventJournal(laneDir, nodeEffectFileSystem);
    const byBatch = new Map<string, {handoff: WorkerEventRecord | null; settledAfter: boolean}>();
    for (const record of records) {
        if (record.laneId !== laneId) continue;
        const batch = record.payload.batch;
        if (typeof batch !== 'string' || batch.length === 0) continue;
        const slot = byBatch.get(batch) ?? {handoff: null, settledAfter: false};
        if (record.payload.role === 'implementer' && record.type === 'handoff') {
            byBatch.set(batch, {handoff: record, settledAfter: false});
            continue;
        }
        if (record.payload.role === 'reviewer' && (record.type === 'accept' || record.type === 'reject')) {
            const current = byBatch.get(batch);
            const handoff = current?.handoff ?? null;
            if (handoff !== null && record.sequence > handoff.sequence) {
                byBatch.set(batch, {handoff, settledAfter: true});
            }
        }
    }
    return [...byBatch.entries()]
        .filter(([, {handoff, settledAfter}]) => handoff !== null && !settledAfter)
        .map(([batchId, {handoff}]) => ({batchId, handoffEventId: handoff!.eventId, implementerSession: handoff!.payload.session}))
        .sort((left, right) => left.batchId.localeCompare(right.batchId));
}