/**
 * Reviewer tmux launch through CA-10's prepare/invoke/verify path (same envelope
 * discipline as implementer `dispatch-batch`, without a watch-dispatch capsule).
 */
import {EffectExecutionError, type EffectOutcome, type EffectPlan} from '../../../../contracts/effects.js';
import type {JsonObject} from '../../../../contracts/types.js';
import type {LaneRuntimeContext, PinnedTaskRuntimeTarget} from '../../../../contracts/taskRuntime.js';
import {
    acquireEffectLocks, appendEffectPhase, classifyReplay, invokeAndVerify, readEffectJournal,
    resolveDeclaredAction, writeInvocationEnvelope, type EffectActionResolver, type EffectClock, type EffectFileSystem,
    type EffectIdFactory, type EffectTaskRunner
} from '../../../effect/index.js';
import {computeIdempotencyKey} from '../../../proposal/proposalIdempotency.js';
import {semanticDigest} from '../../../schemaComposition/jsonCanonicalizer.js';

export const WATCH_AUTO_REVIEW_POLICY = 'watch-auto-review-v1';

export interface WatchReviewEffectDeps {
    readonly files: EffectFileSystem;
    readonly clock: EffectClock;
    readonly ids: EffectIdFactory;
    readonly runner: EffectTaskRunner;
    readonly actions: EffectActionResolver;
    readonly target: PinnedTaskRuntimeTarget;
}

export async function launchReviewerViaEffect(
    context: LaneRuntimeContext, batchId: string, handoffEventId: string, parameters: JsonObject,
    cycleId: string, attempt: number, deps: WatchReviewEffectDeps
): Promise<EffectOutcome> {
    const plan = buildReviewDispatchPlan(context, batchId, handoffEventId, parameters, cycleId, attempt, deps);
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

export function reviewLaunchSucceeded(outcome: EffectOutcome): boolean {
    if (outcome.status === 'applied') return true;
    return outcome.status === 'replayed' && outcome.recordedOutcome.payload.phase === 'verified';
}

function buildReviewDispatchPlan(
    context: LaneRuntimeContext, batchId: string, handoffEventId: string, parameters: JsonObject,
    cycleId: string, attempt: number, deps: WatchReviewEffectDeps
): EffectPlan {
    const declared = resolveDeclaredAction('dispatch-batch');
    const binding = deps.actions.resolveAction(declared.actionId);
    const proposalId = `watch-review:${handoffEventId}:${attempt}`;
    const session = typeof parameters.session === 'string' ? parameters.session : '';
    const operation = typeof parameters.operation === 'string' ? parameters.operation : '';
    const snapshotDigest = semanticDigest({handoffEventId, batchId, session, operation, attempt});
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