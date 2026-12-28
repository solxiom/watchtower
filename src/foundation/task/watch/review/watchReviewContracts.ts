/**
 * Mechanical reviewer auto-launch on implementer handoff (M0, no D1 agent).
 */
export interface WatchReviewLaunchReport {
    readonly batchId: string;
    readonly status: 'launched' | 'skipped' | 'refused';
    readonly session: string | null;
    readonly reason: string | null;
}

export type WatchReviewLaunchReason =
    | 'WATCH_REVIEW_DISABLED'
    | 'WATCH_REVIEW_NO_HANDOFF'
    | 'WATCH_REVIEW_ALREADY_SETTLED'
    | 'WATCH_REVIEW_SESSION_LIVE'
    | 'WATCH_REVIEW_ALREADY_LAUNCHED'
    | 'WATCH_REVIEW_ROUTE_MISSING'
    | 'WATCH_REVIEW_IMPLEMENTER_ROUTE_MISSING'
    | 'WATCH_REVIEW_SAME_OS_USER'
    | 'WATCH_REVIEW_PACK_MISSING'
    | 'WATCH_REVIEW_RUNTIME_UNSUPPORTED'
    | 'WATCH_REVIEW_LAUNCH_FAILED'
    | 'WATCH_REVIEW_POLL_UNAVAILABLE';