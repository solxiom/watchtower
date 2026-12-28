import type {StatusBatchWorker} from '../../contracts/index.js';
import {isWorkerTargetName} from '../../contracts/workerRoutes.js';
import {batchSessionName, parseReviewSession, type StatusBatchEvidence} from './statusBatchEvidence.js';
import type {StatusRolledBatch} from './StatusBatchRollup.js';

export interface StatusBatchWorkersInput {
    readonly prefix: string | null;
    readonly rows: readonly StatusRolledBatch[];
    readonly evidence: StatusBatchEvidence;
    /** Listed tmux sessions, or `null` when tmux could not be observed. */
    readonly sessionNames: readonly string[] | null;
}

/**
 * Lists managed per-batch tmux sessions: dispatch implementer (`<prefix>-batch-<id>`)
 * and independent reviewer (`<prefix>-review-<id>-<osUser>`) when live.
 */
export class StatusBatchWorkers {
    project({prefix, rows, evidence, sessionNames}: StatusBatchWorkersInput): readonly StatusBatchWorker[] {
        if (prefix === null) return [];
        const live = new Set(sessionNames ?? []);
        const implementers = this.implementers(prefix, rows, evidence, live, sessionNames);
        const batchIds = new Set(implementers.map(({batchId}) => batchId));
        for (const row of rows) batchIds.add(row.batchId);
        const reviewers = this.reviewers(prefix, rows, evidence, live, sessionNames, batchIds);
        return [...implementers, ...reviewers];
    }

    private implementers(
        prefix: string, rows: readonly StatusRolledBatch[], evidence: StatusBatchEvidence,
        live: ReadonlySet<string>, sessionNames: readonly string[] | null
    ): readonly StatusBatchWorker[] {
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

    private reviewers(
        prefix: string, rows: readonly StatusRolledBatch[], evidence: StatusBatchEvidence,
        live: ReadonlySet<string>, sessionNames: readonly string[] | null, batchIds: ReadonlySet<string>
    ): readonly StatusBatchWorker[] {
        if (sessionNames === null) return [];
        return [...live].flatMap((session) => {
            const parsed = parseReviewSession(prefix, session, batchIds);
            if (parsed === null || parsed.osUser.length === 0) return [];
            const row = rows.find(({batchId}) => batchId === parsed.batchId);
            const observable = parsed.osUser === evidence.observer;
            return [{
                batchId: parsed.batchId, session, role: 'reviewer' as const, phase: row?.phase ?? null,
                dispatchPhase: null, osUser: parsed.osUser,
                present: live.has(session) ? true : observable ? false : null
            }];
        }).sort((left, right) => left.batchId.localeCompare(right.batchId) || left.session.localeCompare(right.session));
    }
}

function sessionBatchIds(prefix: string, live: ReadonlySet<string>): string[] {
    const start = batchSessionName(prefix, '');
    return [...live].filter(name => name.startsWith(start)).map(name => name.slice(start.length))
        .filter(isWorkerTargetName).sort();
}