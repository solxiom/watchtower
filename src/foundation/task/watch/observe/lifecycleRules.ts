/**
 * Layer 1, second half: whether a batch is stuck, given what its workers have
 * already recorded.
 *
 * A pure function of its evidence, the time, and the lane's policy. A recorded
 * outcome is not the end of a batch: a blocker nobody acts on and a handoff
 * nobody reviews both need a person.
 */
import type {GovernedEvent} from '../guard/batchGovernance.js';
import type {BatchEvidence} from './batchEvidence.js';
import {ruleFinding} from './observeFinding.js';
import {isRunning, judgeWorker} from './observeRules.js';
import type {ObserveFinding, ObserveRuleCode} from './watchObserveContracts.js';

export interface LifecyclePolicy {
    readonly now: Date;
    /** How long a blocker or an unreviewed handoff may wait. */
    readonly graceMs: number;
    /** When the latest pass began. Its review-launch stage has not seen a newer handoff. */
    readonly passAt: string;
    /** Whether a missing session needs attention although its worker recorded a blocker. */
    readonly sessionAlert: boolean;
}

export function judgeBatch(evidence: BatchEvidence, policy: LifecyclePolicy): ObserveFinding {
    const {edge, governance: {implementer, reviewer}} = evidence;
    if (edge?.releaseReason === 'operator-ack') return ruleFinding(evidence, 'ok', [], 'an operator took over this session');
    if (implementer?.type === 'blocked') return judgeBlocked(evidence, implementer, policy);
    if (implementer === null) return judgeUnreported(evidence);
    if (reviewer?.type === 'blocked') return judgeBlocked(evidence, reviewer, policy);
    if (reviewer !== null) return ruleFinding(evidence, 'ok', [], `the reviewer recorded ${reviewer.type}`);
    return judgeHandoff(evidence, implementer, policy);
}

function judgeUnreported(evidence: BatchEvidence): ObserveFinding {
    const {verdict, codes} = judgeWorker(evidence);
    const zombie = evidence.tmux.state === 'absent' && evidence.governance.launch !== null;
    return ruleFinding(evidence, verdict, zombie ? [...codes, 'LIFECYCLE_DISPATCH_ZOMBIE'] : codes, 'the worker pane shows activity');
}

/** Only a running agent counts here: what a stopped one did stays on its screen. */
function judgeBlocked(evidence: BatchEvidence, blocked: GovernedEvent, {now, graceMs, sessionAlert}: LifecyclePolicy): ObserveFinding {
    const {tmux} = evidence;
    if (tmux.state === 'unreadable') return ruleFinding(evidence, 'unknown', ['OBSERVE_CAPTURE_FAILED'], '');
    const absent: readonly ObserveRuleCode[] = tmux.state === 'absent' ? ['SESSION_ABSENT'] : [];
    const acting = tmux.state === 'captured' && isRunning(tmux.pane);
    if (!acting && isOverdue(blocked, now, graceMs)) return ruleFinding(evidence, 'attention', [...absent, 'LIFECYCLE_BLOCKED_STALE'], '');
    if (absent.length > 0 && sessionAlert) return ruleFinding(evidence, 'attention', absent, '');
    return ruleFinding(evidence, 'ok', [], `the ${evidence.role} recorded a blocker and is within its grace period`);
}

/**
 * A refused launch, a reviewer that ended without a verdict, and a reviewer left
 * from an earlier handoff will not fix themselves, so none of them waits.
 */
function judgeHandoff(evidence: BatchEvidence, handoff: GovernedEvent, {now, graceMs, passAt}: LifecyclePolicy): ObserveFinding {
    const {tmux, edge, reviewRefusal, otherReviewers: {settled, unsettled}} = evidence;
    if (tmux.state === 'captured') {
        const {verdict, codes} = judgeWorker(evidence);
        return ruleFinding(evidence, verdict, codes, 'the reviewer pane shows activity');
    }
    const lost: readonly ObserveRuleCode[] = tmux.state === 'absent' && edge !== null ? ['SESSION_ABSENT'] : [];
    const leftover = tmux.state === 'absent' && settled.length + unsettled.length > 0 && Date.parse(handoff.at) <= Date.parse(passAt);
    if (reviewRefusal !== null || lost.length > 0 || leftover || (tmux.state === 'absent' && isOverdue(handoff, now, graceMs))) {
        return ruleFinding(evidence, 'attention', [...lost, 'LIFECYCLE_HANDOFF_NO_REVIEWER'], '');
    }
    return tmux.state === 'unreadable' ? ruleFinding(evidence, 'unknown', ['OBSERVE_CAPTURE_FAILED'], '')
        : ruleFinding(evidence, 'ok', [], 'the handoff waits for its reviewer');
}

function isOverdue({at}: GovernedEvent, now: Date, graceMs: number): boolean {
    return now.getTime() - Date.parse(at) >= graceMs;
}
