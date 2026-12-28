/**
 * Closed vocabulary for applying a reviewer `accept` on the mechanical watch
 * path (`docs/spec/coordinator-automation.md` §14.2). Nothing here performs I/O.
 */

/** Refusals this capsule owns. Git acceptance and effect refusals keep their own codes. */
export const WATCH_ACCEPT_REASONS = [
    'WATCH_ACCEPT_STOPPING',
    'WATCH_ACCEPT_EVENT_UNRESOLVED',
    'WATCH_ACCEPT_BATCH_UNKNOWN',
    'WATCH_ACCEPT_COMMITS_INVALID',
    'WATCH_ACCEPT_REPOSITORY_UNCLAIMED',
    'WATCH_ACCEPT_BASELINE_UNAVAILABLE',
    'WATCH_ACCEPT_NO_CLAIMED_CHANGE',
    'WATCH_ACCEPT_ATTEMPTS_EXHAUSTED'
] as const;

export type WatchAcceptReason = typeof WATCH_ACCEPT_REASONS[number];

/**
 * - `accepted`: acceptance is recorded and every listed commit is published.
 * - `publication-pending`: acceptance is recorded; a push will be retried.
 * - `publication-escalated`: acceptance is recorded; a durable `publication-partial`
 *   event now carries the pushes that remain.
 * - `superseded`: a later reviewer verdict for the batch governs instead.
 * - `refused`: this event recorded no acceptance.
 */
export type WatchAcceptStatus =
    | 'accepted' | 'publication-pending' | 'publication-escalated' | 'superseded' | 'refused';

export interface WatchAcceptReport {
    readonly eventId: string;
    readonly batchId: string | null;
    readonly status: WatchAcceptStatus;
    readonly reason: string | null;
    readonly detail: string | null;
}

/** Why an accept recorded nothing, or why its remaining pushes could not be handed over. */
export class WatchAcceptRefusal extends Error {
    constructor(readonly reason: string, message: string) {
        super(message);
        this.name = 'WatchAcceptRefusal';
    }
}

const MAX_DETAIL = 300;

export function acceptReport(
    event: {readonly eventId: string; readonly batchId: string | null}, status: WatchAcceptStatus,
    reason: string | null = null, detail: string | null = null
): WatchAcceptReport {
    return Object.freeze({
        eventId: event.eventId, batchId: event.batchId, status, reason,
        detail: detail === null ? null : detail.replace(/\s+/gu, ' ').slice(0, MAX_DETAIL)
    });
}

/** Whether the worker cursor may move past the event: its result, or its remaining work, is durable. */
export function settlesAccept({status}: WatchAcceptReport): boolean {
    return status !== 'refused' && status !== 'publication-pending';
}
