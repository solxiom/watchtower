/**
 * Closed vocabulary of lane auto-advance (`docs/spec/v1.md` §11.4). The report is
 * the `advance` member of `WATCH_TICK`. Nothing here performs I/O.
 */
import type {WatchAcceptReport} from '../accept/watchAcceptContracts.js';
import {wasOvertaken, type WatchDispatchReport} from '../dispatch/watchDispatchContracts.js';
import type {WatchReadySummary} from '../watchMechanicalContracts.js';

/** What a person must know. `LIFECYCLE_ADVANCE_OK` alone asks for nothing. */
export const ADVANCE_CODES = [
    'LIFECYCLE_ADVANCE_PAUSED',
    'LIFECYCLE_ADVANCE_AUTHORIZE_FAILED',
    'LIFECYCLE_ADVANCE_ROUTE_UNPLANNED',
    'LIFECYCLE_ADVANCE_PACK_DRIFT',
    'LIFECYCLE_ADVANCE_PUBLISH_STUCK',
    'LIFECYCLE_ADVANCE_PUBLISH_UNKNOWN',
    'LIFECYCLE_ADVANCE_READY_NO_DISPATCH',
    'WATCH_PUBLISH_INTERACTIVE_BLOCKED',
    'LIFECYCLE_ADVANCE_OK'
] as const;
export type AdvanceCode = typeof ADVANCE_CODES[number];

/**
 * - `off`: auto-advance is disabled; only a publication problem is reported.
 * - `idle`: there is nothing to advance, or a person owns the next step; `reason` says which.
 * - `prepared`: authorization and routes stand, and nothing was launched.
 * - `held`: a named problem or the pause stopped the advance.
 */
export type AdvanceOutcome = 'off' | 'idle' | 'prepared' | 'held' | 'dispatched';

export interface AdvancePause {
    readonly reason: string;
    readonly at: string | null;
}

export interface AdvanceAuthorization {
    readonly status: 'written' | 'would-write' | 'kept' | 'not-managed';
    readonly proposalId: string | null;
    readonly replacedProposalId: string | null;
}

export type RouteOrigin = 'installed' | 'dispatch-routes' | 'model-plan';

export interface AdvanceRoutes {
    readonly implementer: RouteOrigin;
    /** `null` when the lane turned automatic review off. */
    readonly reviewer: RouteOrigin | null;
}

export interface AdvancePublication {
    readonly batchId: string | null;
    readonly status: WatchAcceptReport['status'];
    readonly reason: string | null;
    /** Consecutive passes in which this publication was unfinished. */
    readonly passes: number;
}

export interface AdvanceReport {
    readonly outcome: AdvanceOutcome;
    readonly batchId: string | null;
    readonly codes: readonly AdvanceCode[];
    readonly reason: string | null;
    readonly detail: string | null;
    readonly paused: AdvancePause | null;
    readonly authorization: AdvanceAuthorization | null;
    readonly routes: AdvanceRoutes | null;
    readonly publication: AdvancePublication | null;
    readonly warnings: readonly string[];
}

export interface AdvanceInput {
    /** Whether both journals were read in this pass. */
    readonly polled: boolean;
    readonly ready: WatchReadySummary | null;
    readonly accepts: readonly WatchAcceptReport[];
}

export interface AdvanceDecision {
    /** `null` when the lane has nothing to report. */
    readonly report: AdvanceReport | null;
    readonly mayDispatch: boolean;
}

/** The port the mechanical cycle calls before its dispatch stage. */
export interface LaneAdvance {
    prepare(input: AdvanceInput): Promise<AdvanceDecision>;
}

const MAX_TEXT = 300;

export function boundedText(value: string): string {
    return value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, MAX_TEXT);
}

/** Joins what the stage prepared with what the dispatcher then did. */
export function concludeAdvance({report, mayDispatch}: AdvanceDecision, dispatch: WatchDispatchReport | null): AdvanceReport | null {
    if (report === null || report.outcome === 'off' || report.batchId === null || !mayDispatch) return report;
    const publication = report.codes.filter((code) => isPublicationCode(code));
    if (dispatch?.status === 'dispatched') {
        return {...report, outcome: 'dispatched', codes: [...publication, 'LIFECYCLE_ADVANCE_OK'], reason: null, detail: null};
    }
    if (report.outcome !== 'prepared') return report;
    const reason = dispatch?.reason ?? 'WATCH_DISPATCH_STAGE_FAILED';
    return {...report, outcome: 'held', codes: [...publication, ...wasOvertaken(reason) ? [] : [refusalCode(reason)]], reason, detail: dispatch?.detail ?? null};
}

export function needsAttention(code: AdvanceCode): boolean {
    return code !== 'LIFECYCLE_ADVANCE_OK';
}

export function isPublicationCode(code: AdvanceCode): boolean {
    return code === 'LIFECYCLE_ADVANCE_PUBLISH_STUCK' || code === 'LIFECYCLE_ADVANCE_PUBLISH_UNKNOWN' || code === 'WATCH_PUBLISH_INTERACTIVE_BLOCKED';
}

function refusalCode(reason: string): AdvanceCode {
    if (reason === 'WATCH_DISPATCH_BASELINE_DRIFT') return 'LIFECYCLE_ADVANCE_PACK_DRIFT';
    return reason.startsWith('WATCH_DISPATCH_ROUTE_') ? 'LIFECYCLE_ADVANCE_ROUTE_UNPLANNED' : 'LIFECYCLE_ADVANCE_READY_NO_DISPATCH';
}
