/**
 * Closed vocabulary of the operator command that prepares a watcher dispatch
 * (`docs/spec/v1.md` §11.4). Nothing here performs I/O.
 *
 * A refusal the watcher would also raise keeps the watcher's or the validator's
 * own code; these are the ones only the author of a capsule can meet.
 */
export const DISPATCH_AUTHORIZE_REASONS = [
    'DISPATCH_AUTHORIZE_BATCH_UNKNOWN',
    'DISPATCH_AUTHORIZE_ACCEPTANCE_MISSING',
    'DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID',
    'DISPATCH_AUTHORIZE_ACCEPTANCE_UNCOMMITTED',
    'DISPATCH_AUTHORIZE_LANE_STATE_INVALID',
    'DISPATCH_AUTHORIZE_ALREADY_DISPATCHED',
    'DISPATCH_AUTHORIZE_PATH_UNSAFE',
    'DISPATCH_AUTHORIZE_LANE_LOCKED'
] as const;

export type DispatchAuthorizeReason = typeof DISPATCH_AUTHORIZE_REASONS[number];

/** An endpoint the operator attests, with the pool that holds its reserved capacity. */
export interface AttestedEndpoint {
    readonly endpointId: string;
    readonly capacityPoolId: string;
}

/** Absolute paths of the two committed reviewer records. */
export interface AcceptancePaths {
    readonly index: string;
    readonly projection: string;
}

export interface DispatchAuthorizeRequest {
    readonly batchId: string;
    readonly endpoints: readonly AttestedEndpoint[];
    readonly acceptance: AcceptancePaths;
    /** Absolute path of a routes document to install with the capsule. */
    readonly routesPath?: string;
    readonly expiresInHours: number;
    readonly apply: boolean;
}

export interface DispatchRoutesRequest {
    readonly routesPath: string;
    readonly apply: boolean;
}

/** What one reviewer record must name, taken from the lane as it is now. */
export interface AcceptanceSubject {
    readonly subjectKind: 'index' | 'projection';
    readonly subjectId: string;
    readonly subjectRevision: number;
    readonly subjectDigest: `sha256:${string}`;
    readonly packSealId: string;
    readonly journalIdentity: string | null;
}

export interface AcceptanceSubjects {
    readonly index: AcceptanceSubject;
    readonly projection: AcceptanceSubject;
}

/** A gate the capsule does not decide and that would refuse the dispatch today. */
export interface RemainingGate {
    readonly reason: string;
    readonly detail: string;
}

export interface AuthorityFileOutcome {
    readonly path: string;
    readonly status: 'written' | 'unchanged' | 'would-write';
}

export const MAX_EXPIRY_HOURS = 168;
