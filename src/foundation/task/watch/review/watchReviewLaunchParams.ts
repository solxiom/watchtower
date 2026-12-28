import {join} from 'node:path';
import type {WorkerRoute} from '../../../../contracts/workerRoutes.js';
import {isWorkerTargetName} from '../../../../contracts/workerRoutes.js';
import {reviewSessionName} from '../../../status/statusBatchEvidence.js';
import type {DispatchPack} from '../dispatch/watchDispatchPack.js';
import type {DispatchLaneBindings} from '../dispatch/watchLaneBindings.js';

export function reviewerLaunchParameters(
    batchId: string, route: WorkerRoute, pack: DispatchPack, bindings: DispatchLaneBindings
): Record<string, unknown> {
    const batch = pack.batches.get(batchId);
    const checkout = batch === undefined ? undefined : bindings.checkouts.get(batch.primaryRepository);
    const session = reviewSessionName(bindings.tmuxPrefix, batchId, route.osUser);
    if (batch === undefined || checkout === undefined || !isWorkerTargetName(batchId) || !isWorkerTargetName(session)) {
        throw new Error('WATCH_REVIEW_TARGET_INVALID');
    }
    return {
        schemaVersion: 1, operation: 'dispatch-reviewer', batchId, session, osUser: route.osUser,
        cliAdapterId: route.cliAdapterId, model: route.model, effort: route.effort,
        checkout, reviewBrief: join(bindings.packRoot, batch.reviewBrief)
    };
}

export function hasLiveReviewSession(tmuxPrefix: string, batchId: string, sessions: readonly string[]): boolean {
    const head = `${tmuxPrefix}-review-${batchId}-`;
    return sessions.some((name) => name.startsWith(head));
}