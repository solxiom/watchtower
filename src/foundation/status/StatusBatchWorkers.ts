import type {StatusBatchWorker} from '../../contracts/index.js';
import {isWorkerTargetName} from '../../contracts/workerRoutes.js';
import {batchSessionName, type StatusBatchEvidence} from './statusBatchEvidence.js';
import type {StatusRolledBatch} from './StatusBatchRollup.js';

export interface StatusBatchWorkersInput {
    readonly prefix: string | null;
    readonly rows: readonly StatusRolledBatch[];
    readonly evidence: StatusBatchEvidence;
    /** Listed tmux sessions, or `null` when tmux could not be observed. */
    readonly sessionNames: readonly string[] | null;
}

/**
 * Lists the per-batch sessions this lane launched: every open batch with a
 * journaled launch, plus every live session that names one of its batches.
 */
export class StatusBatchWorkers {
    project({prefix, rows, evidence, sessionNames}: StatusBatchWorkersInput): readonly StatusBatchWorker[] {
        if (prefix === null) return [];
        const live = new Set(sessionNames ?? []);
        const unlisted = evidence.graph !== null && evidence.effects !== null ? []
            : sessionBatchIds(prefix, live).filter(batchId => rows.every(row => row.batchId !== batchId));
        return [...rows, ...unlisted.map(batchId => ({batchId, phase: null, launch: null}))]
            .filter(({batchId, phase, launch}) => live.has(batchSessionName(prefix, batchId))
                || launch !== null && phase !== 'accepted')
            .map(({batchId, phase, launch}) => {
                const session = batchSessionName(prefix, batchId);
                const osUser = evidence.osUsers.get(batchId) ?? null;
                const observable = sessionNames !== null && (osUser === null || osUser === evidence.observer);
                return {batchId, session, role: 'implementer' as const, phase, dispatchPhase: launch?.phase ?? null,
                    osUser, present: live.has(session) ? true : observable ? false : null};
            });
    }
}

function sessionBatchIds(prefix: string, live: ReadonlySet<string>): string[] {
    const start = batchSessionName(prefix, '');
    return [...live].filter(name => name.startsWith(start)).map(name => name.slice(start.length))
        .filter(isWorkerTargetName).sort();
}
