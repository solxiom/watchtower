import {output as prettyOutput} from '@nirvana/base/utils/pretty';
import {createWatchtowerError, type JsonObject} from '../../../contracts/index.js';
import {buildCommandResult, renderResult} from '../../../foundation/presentation/index.js';
import {WatchDispatchRefusal, type DispatchAuthorizeReason, type WatchDispatchReason} from '../../../foundation/task/index.js';
import {boundedErrorContext} from '../boundedErrorContext.js';

type ErrorCode = Parameters<typeof createWatchtowerError>[0];

/** A reason outside this map is a `ProposalValidator` code: the lane no longer supports the proposal. */
const CODES: Readonly<Partial<Record<string, ErrorCode>>> = Object.freeze({
    DISPATCH_AUTHORIZE_BATCH_UNKNOWN: 'ERR_INVALID_ARGUMENT',
    DISPATCH_AUTHORIZE_ACCEPTANCE_MISSING: 'ERR_MISSING_DEPENDENCY',
    DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID: 'ERR_UNSAFE_MUTATION',
    DISPATCH_AUTHORIZE_ACCEPTANCE_UNCOMMITTED: 'ERR_UNSAFE_MUTATION',
    DISPATCH_AUTHORIZE_LANE_STATE_INVALID: 'ERR_INTEGRITY_FAILURE',
    DISPATCH_AUTHORIZE_ALREADY_DISPATCHED: 'ERR_EFFECT_CONFLICT',
    DISPATCH_AUTHORIZE_PATH_UNSAFE: 'ERR_UNSAFE_MUTATION',
    DISPATCH_AUTHORIZE_LANE_LOCKED: 'ERR_LOCK_CONFLICT',
    WATCH_DISPATCH_AUTHORIZATION_INVALID: 'ERR_PARSE_FAILURE',
    WATCH_DISPATCH_ENDPOINT_NOT_ADMITTED: 'ERR_UNSAFE_MUTATION',
    WATCH_DISPATCH_ROUTE_INVALID: 'ERR_PARSE_FAILURE',
    WATCH_DISPATCH_ROUTE_MISSING: 'ERR_MISSING_DEPENDENCY',
    WATCH_DISPATCH_UNRESOLVED: 'ERR_EFFECT_CONFLICT'
} satisfies Record<DispatchAuthorizeReason, ErrorCode> & Partial<Record<WatchDispatchReason, ErrorCode>>);

export function presentDispatchResult(
    command: string, data: JsonObject, options: {readonly json: boolean; readonly noColor: boolean}
): void {
    prettyOutput.write(renderResult(buildCommandResult(command, data), options), 'info', 0, true);
}

/** Turns a named refusal into its v1 error; anything else already has its own type. */
export function dispatchError(command: string, lane: string | undefined, error: unknown): unknown {
    if (!(error instanceof WatchDispatchRefusal)) return error;
    return createWatchtowerError(CODES[error.reason] ?? 'ERR_STALE_PROPOSAL', {
        operation: command, target: boundedErrorContext(lane ?? 'selected lane', 'selected lane'),
        remediation: boundedErrorContext(`${error.reason}: ${error.message}`, 'the dispatch was refused')
    });
}
