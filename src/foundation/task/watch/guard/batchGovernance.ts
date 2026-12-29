/**
 * What the lane's durable journals say about one batch in flight: its verified
 * launch, the implementer outcome that governs since then, and the reviewer
 * verdict that answers that handoff. Read-only; an unreadable worker journal
 * reports no outcome.
 */
import type {WorkerEventRecord} from '../../../../contracts/events.js';
import {nodeEffectFileSystem, readEffectJournal} from '../../../effect/index.js';
import {readWorkerEventJournal} from '../../../gitAcceptance/index.js';
import {governingLaunch} from '../../../status/statusBatchEvidence.js';

export interface GovernedEvent {
    readonly type: 'handoff' | 'blocked' | 'accept' | 'reject';
    readonly eventId: string;
    readonly at: string;
}

export interface BatchGovernance {
    /** `null` when the effect journal holds no verified launch. */
    readonly launch: {readonly eventId: string; readonly at: string} | null;
    readonly implementer: GovernedEvent | null;
    /** The reviewer's answer to a governing handoff; `null` while it is awaited. */
    readonly reviewer: GovernedEvent | null;
}

const IMPLEMENTER_OUTCOMES = ['handoff', 'blocked'];
const REVIEWER_OUTCOMES = ['accept', 'reject', 'blocked'];

export function readBatchGovernance(laneDir: string, laneId: string, batchId: string): BatchGovernance {
    const launch = governingLaunch(readEffectJournal(laneDir, nodeEffectFileSystem).records, batchId);
    const verified = launch?.phase === 'verified' ? launch : null;
    const events = workerEvents(laneDir).filter((event) => event.laneId === laneId && event.payload.batch === batchId);
    const implementer = events.filter(({type, at, payload}) => payload.role === 'implementer' && IMPLEMENTER_OUTCOMES.includes(type)
        && (verified === null || Date.parse(at) >= Date.parse(verified.startedAt))).at(-1);
    const reviewer = implementer?.type !== 'handoff' ? undefined : events.filter(({type, sequence, payload}) =>
        payload.role === 'reviewer' && REVIEWER_OUTCOMES.includes(type) && sequence > implementer.sequence).at(-1);
    return {
        launch: verified === null ? null : {eventId: verified.eventId, at: verified.startedAt},
        implementer: governed(implementer), reviewer: governed(reviewer)
    };
}

function workerEvents(laneDir: string): readonly WorkerEventRecord[] {
    try {
        return readWorkerEventJournal(laneDir, nodeEffectFileSystem);
    } catch {
        return [];
    }
}

function governed(event: WorkerEventRecord | undefined): GovernedEvent | null {
    return event === undefined ? null : {type: event.type as GovernedEvent['type'], eventId: event.eventId, at: event.at};
}
