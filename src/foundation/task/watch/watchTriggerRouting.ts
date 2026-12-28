/**
 * Fail-closed routing of durable coordinator events for the foreground watcher
 * (`docs/spec/v1-contracts.md` §4/§9, `docs/spec/coordinator-automation.md` §18).
 *
 * CA-05's `classifyRoute` needs a verified rule artifact and proven guard facts.
 * No installed knowledge pack ships that artifact yet, and a poll candidate
 * carries an event type but no payload, so most guards are unprovable here. This
 * table therefore selects no rule. It answers one narrower question: what is the
 * strictest class the §4 rules could assign to this event type? An unprovable
 * guard can only raise a class, never lower it below its floor.
 *
 * An event type outside the closed registry throws: §9 requires unknown types to
 * pause automated mutation, and a thrown classification holds the cursor.
 */
import {CoordinatorQueueError, type TriggerClass} from '../../../contracts/coordinatorQueue.js';
import {CYCLE_PHASE_EVENTS, type TriggerCandidate} from '../../../contracts/coordinatorReplay.js';
import type {RoutingDecisionClass} from '../../../contracts/routing.js';

/** Records of work already handled elsewhere: observing one is its complete handling. */
const OBSERVATIONS: ReadonlySet<string> = new Set([
    ...CYCLE_PHASE_EVENTS, 'coordinator-triggered', 'coordinator-cycle-started', 'coordinator-context-requested',
    'coordinator-proposal-rejected', 'specification-resolution-advising', 'specification-resolution-proposed',
    'specification-resolution-authorized', 'specification-resolution-rejected', 'specification-resolution-closed',
    'pack-amendment-accepted', 'worktree-specification-synchronized', 'specification-blocker-resolved',
    'specification-blocked-session-resumed'
]);

type Judgment = readonly [Exclude<RoutingDecisionClass, 'M0'>, TriggerClass];

const JUDGMENTS: ReadonlyMap<string, Judgment> = new Map<string, Judgment>([
    ['handoff', ['D1', 'routine-event']],
    ['blocked', ['D2', 'routine-event']],
    // `review-reject-repeated-v1` (D3) cannot be excluded without the correction count.
    ['reject', ['D3', 'routine-event']],
    ['publication-partial', ['D3', 'routine-event']],
    ['coordinator-escalated', ['D3', 'operator-request']],
    ['coordinator-route-unavailable', ['D3', 'operator-request']],
    ['specification-blocker-detected', ['D3', 'safety-escalation']],
    ['specification-revision-activated', ['D3', 'safety-escalation']],
    ['worktree-specification-stale', ['D3', 'safety-escalation']]
]);

/** M0 by rule, but its result is an effect; it stays unhandled and holds the cursor. */
const DEFERRED_EFFECT_EVENT = 'accept';

export interface WatchRoute {
    readonly decisionClass: RoutingDecisionClass;
    readonly triggerClass: TriggerClass;
    /** `true` only when observing the event is all the handling it needs. */
    readonly observed: boolean;
}

export function routeWatchEvent(candidate: TriggerCandidate): WatchRoute {
    if (OBSERVATIONS.has(candidate.eventType)) return {decisionClass: 'M0', triggerClass: 'routine-event', observed: true};
    if (candidate.eventType === DEFERRED_EFFECT_EVENT) {
        return {decisionClass: 'M0', triggerClass: 'routine-event', observed: false};
    }
    const judgment = JUDGMENTS.get(candidate.eventType);
    if (judgment === undefined) {
        throw new CoordinatorQueueError('WATCHER_INGEST_FAILED', candidate.eventId,
            `Event type ${candidate.eventType} is not registered; the cursor is held before sequence ${candidate.sequence}.`);
    }
    return {decisionClass: judgment[0], triggerClass: judgment[1], observed: false};
}
