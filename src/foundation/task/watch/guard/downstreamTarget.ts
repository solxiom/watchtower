/** Names the session a launch created, from the lane's current routes. */
import type {GuardedRole} from '../../../../contracts/watchDispatchEdges.js';
import {reviewSessionName} from '../../../status/statusBatchEvidence.js';
import {readWorkerRoute} from '../dispatch/watchDispatchAuthority.js';
import {workerSessionName} from '../dispatch/watchDispatchLaunch.js';
import {readReviewerRoute} from '../review/readReviewerRoute.js';
import type {DownstreamTarget} from './DispatchEdgeLedger.js';

/** `null` for a reviewer without a route: its session name contains the routed account. */
export function downstreamTarget(laneDir: string, tmuxPrefix: string, role: GuardedRole, batchId: string): DownstreamTarget | null {
    const osUser = routedAccount(laneDir, role, batchId);
    if (role === 'implementer') return {session: workerSessionName(tmuxPrefix, batchId), osUser};
    return osUser === null ? null : {session: reviewSessionName(tmuxPrefix, batchId, osUser), osUser};
}

function routedAccount(laneDir: string, role: GuardedRole, batchId: string): string | null {
    try {
        return (role === 'implementer' ? readWorkerRoute(laneDir, batchId) : readReviewerRoute(laneDir, batchId))?.osUser ?? null;
    } catch {
        return null;
    }
}
