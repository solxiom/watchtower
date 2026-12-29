/**
 * The one M0 recovery of a `dispatch-batch` effect whose outcome is in doubt
 * (`docs/spec/coordinator-automation.md` §14.1, `docs/spec/v1-contracts.md` §9).
 *
 * tmux is the only evidence consulted. When it answers and does not list the
 * batch's session, no worker is running, so the interrupted key is journaled
 * `failed` and the existing rule for a failed launch applies: a retry needs a new
 * proposal. A session that exists, or a tmux that does not answer, proves nothing
 * about the launch, so the batch stays blocked under a reason that says which.
 *
 * It never launches, never closes a session, and never marks a launch verified.
 */
import {EffectExecutionError, isLaunchProfile, type EffectJournalRecord, type EffectPlan} from '../../../../contracts/effects.js';
import type {LaneRuntimeContext} from '../../../../contracts/taskRuntime.js';
import {
    acquireEffectLocks, appendEffectPhase, consumeInvocationEnvelope, envelopePath, nodeEffectFileSystem,
    type EffectClock, type EffectIdFactory
} from '../../../effect/index.js';
import {NirvanaTmuxObserver} from '../../../observation/index.js';
import {dispatchReport, type WatchDispatchReport} from './watchDispatchContracts.js';
import {readInDoubtDispatch, type InDoubtDispatch} from './watchDispatchState.js';

/** Lists the watching account's tmux sessions; rejects when tmux gives no answer. */
export type SessionLister = (context: LaneRuntimeContext) => Promise<readonly string[]>;

export interface DispatchRecoveryPorts {
    readonly sessions: SessionLister;
    readonly clock: EffectClock;
    readonly ids: EffectIdFactory;
}

/** The launch leaf runs with the same `PATH` and default socket, so both see one server. */
export const tmuxSessions: SessionLister = ({laneDir, baseEnvironment}) =>
    new NirvanaTmuxObserver({cwd: laneDir, path: baseEnvironment.path}).listSessionNames();

export async function recoverDispatch(
    batchId: string, session: string, context: LaneRuntimeContext, ports: DispatchRecoveryPorts
): Promise<WatchDispatchReport> {
    // Read before tmux is asked, so a launch that ends in between is noticed under the lock.
    const observed = readInDoubtDispatch(context.laneDir, batchId);
    let sessions: readonly string[];
    try {
        sessions = await ports.sessions(context);
    } catch {
        return dispatchReport(batchId, 'uncertain', 'WATCH_DISPATCH_SESSION_UNKNOWN',
            `An earlier launch is unproven and tmux did not list its sessions. If no tmux server runs, start one `
            + `(tmux new-session -d); the next pass then checks for ${session}.`);
    }
    if (sessions.includes(session)) {
        return dispatchReport(batchId, 'uncertain', 'WATCH_DISPATCH_SESSION_PRESENT',
            `An earlier launch is unproven and its session exists. Inspect it: tmux attach -t =${session}. `
            + 'Let the worker finish, or end the session to release the batch; it is not launched again meanwhile.');
    }
    return settleAbsent(batchId, session, context, observed, ports);
}

function settleAbsent(
    batchId: string, session: string, {laneDir}: LaneRuntimeContext, observed: InDoubtDispatch, ports: DispatchRecoveryPorts
): WatchDispatchReport {
    let lock: ReturnType<typeof acquireEffectLocks>;
    try {
        lock = acquireEffectLocks(laneDir, ['lane'], nodeEffectFileSystem);
    } catch (error) {
        if (!(error instanceof EffectExecutionError)) throw error;
        return unresolved(batchId, 'another effect holds the lane lock');
    }
    try {
        const current = readInDoubtDispatch(laneDir, batchId);
        if (current.nextSequence !== observed.nextSequence) return unresolved(batchId, 'the effect journal changed during the check');
        current.records.forEach((record, index) => {
            settleFailed(laneDir, record, `no tmux session ${session} exists; the launch left no running worker`,
                current.nextSequence + index, ports);
        });
    } finally {
        lock.release();
    }
    return dispatchReport(batchId, 'refused', 'WATCH_DISPATCH_RECOVERED',
        `tmux has no session ${session}, so the unproven launch is now journaled failed. Check the checkout for work it left, `
        + 'fix the route if it was the cause, then run wt coordinator dispatch authorize to allow one retry.');
}

/** An envelope a crash left behind is spent first: it still authorizes the launch being written off. */
function settleFailed(
    laneDir: string, record: EffectJournalRecord, outcome: string, sequence: number, {clock, ids}: DispatchRecoveryPorts
): void {
    const files = nodeEffectFileSystem;
    const plan = journaledPlan(record);
    const envelope = envelopePath(laneDir, plan);
    if (files.fileExists(envelope)) consumeInvocationEnvelope(envelope, files, clock);
    appendEffectPhase(laneDir, plan, 'failed', outcome, sequence, {files, clock, ids});
}

/** The journaled identity of the effect. Members a phase record does not carry stay empty and are never written. */
function journaledPlan({laneId, correlationId, causationId, policyVersion, payload}: EffectJournalRecord): EffectPlan {
    return {
        schemaVersion: 1, laneId, cycleId: correlationId, proposalId: causationId ?? '', policyVersion,
        effect: payload.effect, actionId: payload.actionId, targetIds: payload.targetIds,
        idempotencyKey: payload.idempotencyKey, preconditionDigest: payload.preconditionDigest as EffectPlan['preconditionDigest'],
        scope: 'external', taskId: '', snapshotDigest: '', parameters: isLaunchProfile(payload.launch) ? payload.launch : {}
    };
}

function unresolved(batchId: string, cause: string): WatchDispatchReport {
    return dispatchReport(batchId, 'uncertain', 'WATCH_DISPATCH_UNRESOLVED',
        `An earlier launch is unproven and could not be resolved in this pass: ${cause}. The next pass tries again.`);
}
