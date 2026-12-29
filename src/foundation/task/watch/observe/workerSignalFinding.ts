/**
 * What a signal adds to a look: an agent that says it is blocked, has a question,
 * or gives its own reason needs a person; one that says its outcome is ready owes
 * the journal an event. A pure function; the agent's message is only ever quoted.
 */
import type {WorkerAgentSignalRecordV1, WorkerSignalReason} from '../../../../contracts/workerSignals.js';
import type {BatchGovernance} from '../guard/batchGovernance.js';
import {boundedLine, type ObserveFinding, type ObserveRuleCode} from './watchObserveContracts.js';

const SAID: Readonly<Record<WorkerSignalReason, string>> = {
    idle: 'is idle',
    blocked: 'is blocked',
    question: 'has a question',
    'outcome-ready': 'has an outcome ready',
    'review-done': 'finished its review',
    'handoff-pending': 'has a handoff pending',
    other: 'gave its own reason'
};
const NEEDS_PERSON: Readonly<Partial<Record<WorkerSignalReason, ObserveRuleCode>>> = {
    blocked: 'SIGNAL_WORKER_BLOCKED', question: 'SIGNAL_WORKER_QUESTION', other: 'SIGNAL_WORKER_OTHER'
};
const OUTCOME_REASONS: readonly WorkerSignalReason[] = ['outcome-ready', 'review-done', 'handoff-pending'];
const MAX_SUMMARY = 1_000;

export function announcesOutcome({reason}: WorkerAgentSignalRecordV1): boolean {
    return OUTCOME_REASONS.includes(reason);
}

/** Whether the lane's journal still lacks the event this signal announced. An old signal says nothing about a later round. */
export function owesOutcome(signal: WorkerAgentSignalRecordV1, {implementer, reviewer}: BatchGovernance): boolean {
    if (!announcesOutcome(signal)) return false;
    const later = implementer !== null && Date.parse(implementer.at) > Date.parse(signal.emittedAt);
    if (later) return false;
    // A reviewer answers a handoff. Without one there is nothing to accept or reject.
    if (signal.role === 'reviewer') return implementer?.type === 'handoff' && (reviewer === null || reviewer.type === 'blocked');
    return signal.role === 'implementer' && (implementer?.type !== 'handoff' || reviewer?.type === 'reject');
}

export function signalFinding(signal: WorkerAgentSignalRecordV1, seen: ObserveFinding, owes: boolean): ObserveFinding {
    const code = NEEDS_PERSON[signal.reason];
    const summary = boundedLine(`${stopped(signal)}. ${seen.summary}`, MAX_SUMMARY);
    if (code !== undefined) {
        return {
            verdict: 'attention', codes: [code, ...seen.codes], summary,
            recommendedOperatorSteps: [...unique(seen.recommendedOperatorSteps, look(signal)), 'Answer the agent there, then let it continue.']
        };
    }
    if (!owes) return {...seen, summary};
    return {
        verdict: seen.verdict === 'attention' ? 'attention' : 'unknown', codes: ['SIGNAL_OUTCOME_UNRECORDED', ...seen.codes], summary,
        recommendedOperatorSteps: [...seen.recommendedOperatorSteps, remind(signal)]
    };
}

/** The announced event is still missing after the configured number of passes. */
export function overdueFinding(signal: WorkerAgentSignalRecordV1): ObserveFinding {
    return {
        verdict: 'attention', codes: ['SIGNAL_OUTCOME_UNRECORDED'],
        summary: boundedLine(`${stopped(signal)}, but no outcome was recorded since.`, MAX_SUMMARY),
        recommendedOperatorSteps: [look(signal), remind(signal)]
    };
}

function stopped({batchId, session, role, reason, message}: WorkerAgentSignalRecordV1): string {
    return `${batchId ?? session}: the ${role === 'other' ? 'agent' : role} stopped and ${SAID[reason]}`
        + (message === undefined ? '' : ` ("${message}")`);
}

function look({session}: WorkerAgentSignalRecordV1): string {
    return `Look at the worker: tmux attach -t =${session}`;
}

function remind({role}: WorkerAgentSignalRecordV1): string {
    return `Have the ${role} record its outcome with wt worker event append `
        + `(${role === 'reviewer' ? '--type=accept or --type=reject' : '--type=handoff or --type=blocked'}).`;
}

function unique(steps: readonly string[], step: string): readonly string[] {
    return steps.includes(step) ? steps : [step, ...steps];
}
