/** Names the session a launch created and its account, from the lane's records. */
import type {EffectJournalRecord} from '../../../../contracts/effects.js';
import type {GuardedRole} from '../../../../contracts/watchDispatchEdges.js';
import {nodeEffectFileSystem, readEffectJournal} from '../../../effect/index.js';
import {implementerLaunch, reviewerLaunch} from '../../../scheduling/index.js';
import {readWorkerRoute} from '../dispatch/watchDispatchAuthority.js';
import {workerSessionName} from '../dispatch/watchDispatchLaunch.js';
import {readReviewerRoute} from '../review/readReviewerRoute.js';
import {launchedReviewSession} from '../review/reviewLaunchState.js';
import type {DownstreamTarget} from './DispatchEdgeLedger.js';

/** `null` when no reviewer launch is known for the handoff `causationId`. */
export function downstreamTarget(
    laneDir: string, tmuxPrefix: string, role: GuardedRole, batchId: string, causationId: string
): DownstreamTarget | null {
    if (role === 'implementer') {
        const launch = implementerLaunch(recordsOf(laneDir), batchId);
        return {session: workerSessionName(tmuxPrefix, batchId), osUser: launch?.osUser ?? routedAccount(laneDir, role, batchId)};
    }
    const session = launchedReviewSession(laneDir, tmuxPrefix, batchId, causationId);
    if (session === null) return null;
    return {session, osUser: reviewerLaunch(recordsOf(laneDir), batchId, session)?.osUser ?? routedAccount(laneDir, role, batchId)};
}

function recordsOf(laneDir: string): readonly EffectJournalRecord[] {
    return readEffectJournal(laneDir, nodeEffectFileSystem).records;
}

/** Only for a launch that recorded no account. */
function routedAccount(laneDir: string, role: GuardedRole, batchId: string): string | null {
    try {
        return (role === 'implementer' ? readWorkerRoute(laneDir, batchId) : readReviewerRoute(laneDir, batchId))?.osUser ?? null;
    } catch {
        return null;
    }
}
