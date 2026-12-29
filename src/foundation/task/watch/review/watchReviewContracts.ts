/**
 * Mechanical reviewer auto-launch on implementer handoff (M0, no D1 agent).
 */
export interface WatchReviewLaunchReport {
    readonly batchId: string;
    readonly status: 'launched' | 'skipped' | 'refused';
    readonly session: string | null;
    /** On `launched`, only `WATCH_REVIEW_SESSION_STALE`: the review started beside `staleSessions`. */
    readonly reason: string | null;
    /** Live sessions whose reviewer already answered an earlier handoff. An operator may close them. */
    readonly staleSessions?: readonly string[];
}

export type WatchReviewLaunchReason =
    | 'WATCH_REVIEW_DISABLED'
    | 'WATCH_REVIEW_NO_HANDOFF'
    | 'WATCH_REVIEW_ALREADY_SETTLED'
    | 'WATCH_REVIEW_SESSION_LIVE'
    | 'WATCH_REVIEW_SESSION_STALE'
    | 'WATCH_REVIEW_ALREADY_LAUNCHED'
    | 'WATCH_REVIEW_ROUTE_MISSING'
    | 'WATCH_REVIEW_IMPLEMENTER_UNKNOWN'
    | 'WATCH_REVIEW_SAME_OS_USER'
    | 'WATCH_REVIEW_PACK_MISSING'
    | 'WATCH_REVIEW_RUNTIME_UNSUPPORTED'
    | 'WATCH_REVIEW_LAUNCH_FAILED'
    | 'WATCH_REVIEW_LAUNCH_UNCERTAIN'
    | 'WATCH_REVIEW_ROUTE_PROFILE_MISMATCH'
    /** The route, the attempt, or the checkout changed between planning and the lane lock. */
    | 'WATCH_REVIEW_STATE_CHANGED'
    | 'WATCH_REVIEW_POLL_UNAVAILABLE';

/** Raised before the first journal record, so nothing was started. */
export class ReviewLaunchRefusal extends Error {
    constructor(
        readonly status: 'skipped' | 'refused', readonly reason: WatchReviewLaunchReason,
        /** The live session that prevents the launch. */
        readonly session: string | null = null
    ) {
        super(reason);
        this.name = 'ReviewLaunchRefusal';
    }
}
