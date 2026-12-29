/** Names the session a launch created, from the lane's records and current routes. */
import type {GuardedRole} from '../../../../contracts/watchDispatchEdges.js';
import {readWorkerRoute} from '../dispatch/watchDispatchAuthority.js';
import {workerSessionName} from '../dispatch/watchDispatchLaunch.js';
import {readReviewerRoute} from '../review/readReviewerRoute.js';
import {launchedReviewSession} from '../review/reviewLaunchState.js';
import type {DownstreamTarget} from './DispatchEdgeLedger.js';

/** `null` when no reviewer launch is known for the handoff `causationId`. */
export function downstreamTarget(
    laneDir: string, tmuxPrefix: string, role: GuardedRole, batchId: string, causationId: string
): DownstreamTarget | null {
    const osUser = routedAccount(laneDir, role, batchId);
    if (role === 'implementer') return {session: workerSessionName(tmuxPrefix, batchId), osUser};
    const session = launchedReviewSession(laneDir, tmuxPrefix, batchId, causationId);
    return session === null ? null : {session, osUser};
}

function routedAccount(laneDir: string, role: GuardedRole, batchId: string): string | null {
    try {
        return (role === 'implementer' ? readWorkerRoute(laneDir, batchId) : readReviewerRoute(laneDir, batchId))?.osUser ?? null;
    } catch {
        return null;
    }
}
