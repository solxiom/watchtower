import type {StatusEventView, StatusWarningCode, WorkerEventRecord} from '../../contracts/index.js';
import type {RuntimeSessionNames} from '../observation/index.js';
import {batchSessionName} from './statusBatchEvidence.js';
import type {StatusSessionObservation} from './StatusLiveObserver.js';

const ROLE_TYPES = {
    implementer: new Set(['handoff', 'blocked']),
    reviewer: new Set(['accept', 'reject', 'blocked'])
} as const;

export interface StatusEventProjectionResult {
    readonly latest: WorkerEventRecord | undefined;
    readonly view: StatusEventView | null;
    readonly rejectedCount: number;
    /** Every record authoritative for this lane, in journal order. */
    readonly qualified: readonly WorkerEventRecord[];
}

export class StatusEventProjection {
    project(records: readonly WorkerEventRecord[], laneId: string, expected: RuntimeSessionNames | undefined,
        warnings: StatusWarningCode[], tmuxPrefix: string | null = null): StatusEventProjectionResult {
        const known = records.filter(record => record.laneId === laneId && ROLE_TYPES[record.payload.role].has(record.type));
        const qualified = expected === undefined ? []
            : known.filter(record => isExpectedSession(record, known, expected, tmuxPrefix));
        const rejectedCount = records.length - qualified.length;
        if (rejectedCount > 0) warnings.push('DURABLE_EVENT_REJECTED');
        const latest = qualified.reduce<WorkerEventRecord | undefined>((result, record) =>
            result === undefined || record.sequence > result.sequence ? record : result, undefined);
        return {latest, view: latest === undefined ? null : eventView(latest), rejectedCount, qualified};
    }

    workerWarnings(lifecycle: string, batch: string | null, latest: WorkerEventRecord | undefined,
        sessions: StatusSessionObservation, warnings: StatusWarningCode[], tmuxPrefix: string | null = null): void {
        if (lifecycle !== 'active' || batch === null) return;
        const matching = latest?.payload.batch === batch ? latest : undefined;
        if (matching?.type === 'accept' || matching?.type === 'blocked') {
            warnings.push('PENDING_WORKER_EVENT');
            return;
        }
        const role = matching?.type === 'handoff' ? 'reviewer' : 'implementer';
        const batchSession = tmuxPrefix === null ? null : batchSessionName(tmuxPrefix, batch);
        const present = sessions.workerPresent[role] || batchSession !== null && sessions.names?.includes(batchSession) === true;
        if (!present) warnings.push('WORKER_SESSION_MISSING');
    }
}

/**
 * An implementer reports from its lane or batch session. No journal records a
 * reviewer launch, so a reviewer qualifies as the accept effect judges it: by
 * not being a session that implemented the batch.
 */
function isExpectedSession({payload}: WorkerEventRecord, known: readonly WorkerEventRecord[],
    expected: RuntimeSessionNames, tmuxPrefix: string | null): boolean {
    const {role, batch, session} = payload;
    if (session === expected.workers[role]) return true;
    if (tmuxPrefix === null) return false;
    const launched = session === batchSessionName(tmuxPrefix, batch);
    if (role === 'implementer') return launched;
    return !launched && session !== expected.workers.implementer && !known.some(({payload: other}) =>
        other.role === 'implementer' && other.batch === batch && other.session === session);
}

function eventView(event: WorkerEventRecord): StatusEventView {
    return {eventId: event.eventId, type: event.type as StatusEventView['type'], sequence: event.sequence, at: event.at,
        role: event.payload.role, batch: event.payload.batch, session: event.payload.session};
}
