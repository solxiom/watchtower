/**
 * Closed vocabulary for the watcher's preauthorized M0 dispatch
 * (`docs/spec/coordinator-automation.md` §14.1). Nothing here performs I/O.
 */

/** Refusals this capsule owns. Validator and executor refusals keep their own codes. */
export const WATCH_DISPATCH_REASONS = [
    'WATCH_DISPATCH_POLL_UNAVAILABLE',
    'WATCH_DISPATCH_AUTHORIZATION_MISSING',
    'WATCH_DISPATCH_AUTHORIZATION_INVALID',
    'WATCH_DISPATCH_AUTHORIZATION_MISMATCH',
    'WATCH_DISPATCH_ROUTE_MISSING',
    'WATCH_DISPATCH_ROUTE_INVALID',
    'WATCH_DISPATCH_ROUTE_PROFILE_MISMATCH',
    'WATCH_DISPATCH_ENDPOINT_NOT_ADMITTED',
    // Found under the lane lock: what this pass had judged no longer holds.
    'WATCH_DISPATCH_READY_SET_CHANGED',
    'WATCH_DISPATCH_ROUTE_CHANGED',
    'WATCH_DISPATCH_TARGET_INVALID',
    'WATCH_DISPATCH_RUNTIME_UNSUPPORTED',
    'WATCH_DISPATCH_BASELINE_DRIFT',
    'WATCH_DISPATCH_PREVIOUS_ATTEMPT_FAILED',
    // An earlier launch is unproven: what its recovery found in this pass.
    'WATCH_DISPATCH_SESSION_PRESENT',
    'WATCH_DISPATCH_SESSION_UNKNOWN',
    'WATCH_DISPATCH_RECOVERED',
    'WATCH_DISPATCH_UNRESOLVED'
] as const;

/** The lane moved on while a launch was prepared. Nothing is wrong; the next pass decides again. */
export function wasOvertaken(reason: string): boolean {
    return reason === 'WATCH_DISPATCH_READY_SET_CHANGED' || reason === 'WATCH_DISPATCH_ROUTE_CHANGED' || reason === 'ADVANCE_STATE_CHANGED';
}

export type WatchDispatchReason = typeof WATCH_DISPATCH_REASONS[number];

export type WatchDispatchStatus = 'dispatched' | 'already-dispatched' | 'refused' | 'uncertain';

export interface WatchDispatchReport {
    readonly batchId: string;
    readonly status: WatchDispatchStatus;
    readonly reason: string | null;
    readonly detail: string | null;
}

/** Raised before any effect is attempted, so authoritative bytes are unchanged. */
export class WatchDispatchRefusal extends Error {
    constructor(readonly reason: string, message: string) {
        super(message);
        this.name = 'WatchDispatchRefusal';
    }
}

const MAX_DETAIL = 300;

export function dispatchReport(
    batchId: string, status: WatchDispatchStatus, reason: string | null, detail: string | null
): WatchDispatchReport {
    return Object.freeze({
        batchId, status, reason, detail: detail === null ? null : detail.replace(/\s+/gu, ' ').slice(0, MAX_DETAIL)
    });
}

/** Whether a dispatch outcome leaves the ready batch waiting for someone. */
export function leavesBatchWaiting(report: WatchDispatchReport | null): boolean {
    return report === null || report.status === 'refused' || report.status === 'uncertain';
}
