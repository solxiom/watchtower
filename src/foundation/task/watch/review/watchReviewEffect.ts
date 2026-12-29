/**
 * Reviewer tmux launch through CA-10's lock, journal, envelope, and verify path.
 *
 * `EffectExecutor` needs a proposal and its capsule, and a review has neither: the
 * implementer's handoff event is its authority. So this is the documented equivalent
 * (`docs/spec/v1.md` §11.4). It keeps the executor's order: lane lock, replay fence,
 * revalidation of everything the launch rests on, envelope, `prepared`, one task.
 */
import {EffectExecutionError, type EffectOutcome, type EffectPlan} from '../../../../contracts/effects.js';
import type {JsonObject} from '../../../../contracts/types.js';
import type {LaneRuntimeContext, PinnedTaskRuntimeTarget} from '../../../../contracts/taskRuntime.js';
import {
    acquireEffectLocks, appendEffectPhase, classifyReplay, invokeAndVerify, readEffectJournal,
    resolveDeclaredAction, writeInvocationEnvelope, type EffectActionResolver, type EffectClock, type EffectFileSystem,
    type EffectIdFactory, type EffectTaskRunner
} from '../../../effect/index.js';
import {reviewProposalId, type ReviewAttempt} from './reviewAttempts.js';
import {computeIdempotencyKey} from '../../../proposal/index.js';
import {semanticDigest} from '../../../schemaComposition/index.js';

export const WATCH_AUTO_REVIEW_POLICY = 'watch-auto-review-v1';

export interface WatchReviewEffectDeps {
    readonly files: EffectFileSystem;
    readonly clock: EffectClock;
    readonly ids: EffectIdFactory;
    readonly runner: EffectTaskRunner;
    readonly actions: EffectActionResolver;
    readonly target: PinnedTaskRuntimeTarget;
    /** Judges the launch again under the lane lock; a refusal is thrown to the caller. */
    readonly revalidate: () => Promise<void>;
}

export interface ReviewEffectRequest {
    readonly context: LaneRuntimeContext;
    readonly batchId: string;
    readonly handoffEventId: string;
    readonly parameters: JsonObject;
    readonly cycleId: string;
    readonly attempt: ReviewAttempt;
}

export async function launchReviewerViaEffect(request: ReviewEffectRequest, deps: WatchReviewEffectDeps): Promise<EffectOutcome> {
    const {context} = request;
    const plan = buildReviewDispatchPlan(request, deps);
    let lock;
    try {
        lock = acquireEffectLocks(context.laneDir, ['lane'], deps.files);
    } catch (error) {
        return refusalFor(error);
    }
    try {
        const journal = readEffectJournal(context.laneDir, deps.files);
        const replayed = classifyReplay(journal, plan);
        if (replayed !== null) return replayed;
        await deps.revalidate();
        const binding = deps.actions.resolveAction(plan.actionId);
        const envelope = writeInvocationEnvelope(
            {laneDir: context.laneDir, plan, binding, target: deps.target, lockId: lock.lockId, laneLockHeld: true}, deps
        );
        const sequence = journal.nextSequence;
        const records = [appendEffectPhase(context.laneDir, plan, 'prepared', 'watch auto-review dispatch plan journaled', sequence, deps)];
        return await invokeAndVerify(
            {laneDir: context.laneDir, plan, envelope, runtimeContext: context, records, lastSequence: sequence}, deps
        );
    } catch (error) {
        return refusalFor(error);
    } finally {
        lock.release();
    }
}

/** Its key names the handoff and the attempt only, so another route or session is not another attempt. */
function buildReviewDispatchPlan(
    {context, batchId, handoffEventId, parameters, cycleId, attempt}: ReviewEffectRequest, deps: WatchReviewEffectDeps
): EffectPlan {
    const declared = resolveDeclaredAction('dispatch-batch');
    const binding = deps.actions.resolveAction(declared.actionId);
    const proposalId = reviewProposalId(handoffEventId, attempt);
    const snapshotDigest = semanticDigest({handoffEventId, batchId, operation: 'dispatch-reviewer', attempt});
    const targetIds = Object.freeze([batchId]);
    return Object.freeze({
        schemaVersion: 1 as const,
        laneId: context.laneId,
        cycleId,
        proposalId,
        effect: 'dispatch-batch',
        actionId: declared.actionId,
        taskId: binding.taskId,
        scope: declared.scope,
        targetIds,
        parameters: Object.freeze({...parameters}),
        preconditionDigest: snapshotDigest,
        idempotencyKey: computeIdempotencyKey(
            context.laneId, proposalId, 'dispatch-batch', targetIds, snapshotDigest, WATCH_AUTO_REVIEW_POLICY
        ),
        snapshotDigest,
        policyVersion: WATCH_AUTO_REVIEW_POLICY
    });
}

function refusalFor(error: unknown): EffectOutcome {
    if (error instanceof EffectExecutionError) {
        return {status: 'refused', reason: error.reason, subject: error.subject, message: error.message};
    }
    throw error;
}
