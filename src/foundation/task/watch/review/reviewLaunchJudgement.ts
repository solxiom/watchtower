/**
 * Whether one handoff may get a reviewer, and exactly which.
 *
 * The launcher asks twice: before it plans, to report well, and again under the
 * lane lock, where the answer binds. Everything but the live sessions is read from
 * the lane's files on each call, so nothing from the first answer is trusted.
 */
import type {LaneRuntimeContext} from '../../../../contracts/taskRuntime.js';
import type {JsonObject} from '../../../../contracts/types.js';
import type {WorkerRoute} from '../../../../contracts/workerRoutes.js';
import {nodeEffectFileSystem, readEffectJournal} from '../../../effect/index.js';
import {implementerLaunch} from '../../../scheduling/index.js';
import {requireKnownProfile} from '../dispatch/endpointProfiles.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';
import type {DispatchPack} from '../dispatch/watchDispatchPack.js';
import type {DispatchLaneBindings} from '../dispatch/watchLaneBindings.js';
import {readAutoReviewEnabled, readReviewerRoute} from './readReviewerRoute.js';
import {nextReviewAttempt, readReviewAttempts, type ReviewAttempt} from './reviewAttempts.js';
import {readLaunchedHandoff} from './reviewLaunchState.js';
import {readReviewSessions} from './reviewSessions.js';
import {ReviewLaunchRefusal, type WatchReviewLaunchReason} from './watchReviewContracts.js';
import {batchesAwaitingReview, type ReviewHandoffCandidate} from './watchReviewHandoff.js';
import {reviewerLaunchParameters} from './watchReviewLaunchParams.js';

export interface ReviewLaunchQuestion {
    readonly context: LaneRuntimeContext;
    readonly candidate: ReviewHandoffCandidate;
    readonly pack: DispatchPack;
    readonly bindings: DispatchLaneBindings;
    /** Every tmux session that is live now. */
    readonly live: readonly string[];
    /** Whether the lane's settings let a stuck review of this batch be launched once more. */
    readonly retry: boolean;
    readonly accepts: (context: LaneRuntimeContext, parameters: JsonObject) => boolean;
}

export interface ReviewLaunch {
    readonly attempt: ReviewAttempt;
    readonly parameters: JsonObject;
    /** Live sessions of this batch whose reviewer already answered an earlier handoff. */
    readonly settled: readonly string[];
}

/** Throws a `ReviewLaunchRefusal` for every reason not to launch. */
export function judgeReviewLaunch({context, candidate, pack, bindings, live, retry, accepts}: ReviewLaunchQuestion): ReviewLaunch {
    const {laneDir, laneId} = context;
    const {batchId, handoffEventId} = candidate;
    if (!retry && !readAutoReviewEnabled(laneDir)) throw new ReviewLaunchRefusal('skipped', 'WATCH_REVIEW_DISABLED');
    if (!batchesAwaitingReview(laneDir, laneId).some((waiting) => waiting.batchId === batchId && waiting.handoffEventId === handoffEventId)) {
        throw new ReviewLaunchRefusal('skipped', 'WATCH_REVIEW_ALREADY_SETTLED');
    }
    const {current, settled, unsettled} = readReviewSessions({laneDir, laneId, tmuxPrefix: bindings.tmuxPrefix, batchId, handoffEventId, live});
    const occupied = current ?? unsettled[0];
    if (occupied !== undefined) throw new ReviewLaunchRefusal('skipped', 'WATCH_REVIEW_SESSION_LIVE', occupied);
    const attempt = nextReviewAttempt(readReviewAttempts(laneDir, handoffEventId), readLaunchedHandoff(laneDir, batchId) === handoffEventId, retry);
    const route = independentRoute(laneDir, candidate);
    let parameters: JsonObject;
    try {
        parameters = reviewerLaunchParameters(batchId, handoffEventId, route, pack, bindings) as JsonObject;
    } catch {
        throw new ReviewLaunchRefusal('refused', 'WATCH_REVIEW_PACK_MISSING');
    }
    if (!accepts(context, parameters)) throw new ReviewLaunchRefusal('refused', 'WATCH_REVIEW_RUNTIME_UNSUPPORTED');
    return {attempt, parameters, settled};
}

/**
 * The reviewer's route, of another account than the one that implemented. That is what the launch of
 * the session that handed off recorded; the implementer's route file may have been edited since.
 */
function independentRoute(laneDir: string, {batchId, implementerSession}: ReviewHandoffCandidate): WorkerRoute {
    const reviewer = readReviewerRoute(laneDir, batchId);
    if (reviewer === null) throw new ReviewLaunchRefusal('refused', 'WATCH_REVIEW_ROUTE_MISSING');
    const implementer = implementerLaunch(readEffectJournal(laneDir, nodeEffectFileSystem).records, batchId);
    if (implementer?.session !== implementerSession) throw new ReviewLaunchRefusal('refused', 'WATCH_REVIEW_IMPLEMENTER_UNKNOWN');
    if (implementer.osUser === reviewer.osUser) throw new ReviewLaunchRefusal('refused', 'WATCH_REVIEW_SAME_OS_USER');
    trusted('WATCH_REVIEW_ROUTE_PROFILE_MISMATCH', () => { requireKnownProfile(laneDir, reviewer); });
    return reviewer;
}

function trusted<T>(reason: WatchReviewLaunchReason, read: () => T): T {
    try {
        return read();
    } catch (error) {
        if (error instanceof WatchDispatchRefusal) throw new ReviewLaunchRefusal('refused', reason);
        throw error;
    }
}
