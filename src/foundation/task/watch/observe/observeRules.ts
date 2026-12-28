/**
 * Layer 1: the deterministic judgement of one batch in flight.
 *
 * A pure function of its evidence. It names known launch failures and otherwise
 * stays undecided: `ok` needs a sign that the worker is active, or the worker's
 * own durable outcome, and never means the work is good or accepted.
 */
import {isPlaceholderModel, type RouteEvidence} from './observeRoute.js';
import type {PaneTail} from './paneEvidence.js';
import type {ObserveFinding, ObserveRuleCode, ObserveVerdict} from './watchObserveContracts.js';

export type SessionEvidence =
    | {readonly state: 'absent'}
    | {readonly state: 'captured'; readonly pane: PaneTail}
    /** tmux did not answer, or the pane could not be read. */
    | {readonly state: 'unreadable'};

export interface BatchEvidence {
    readonly laneSlug: string;
    readonly batchId: string;
    readonly session: string;
    /** The batch's implementer already recorded a handoff or a blocker. */
    readonly outcomeReported: boolean;
    readonly route: RouteEvidence;
    readonly tmux: SessionEvidence;
}

/** Up to 80 characters of one sentence; a dot inside a model name does not end it. */
const UNSUPPORTED_MODEL: readonly RegExp[] = [
    /\bmodel\b(?:[^.]|\.(?=\S)){0,80}\b(?:is|are) not (?:supported|available|found)\b/iu,
    /\bmodel\b(?:[^.]|\.(?=\S)){0,80}\bdoes not exist\b/iu,
    /\b(?:unsupported|unknown|invalid) model\b/iu,
    /\bissue with the selected model\b/iu,
    /\bmodel_not_found\b/iu,
    /\bconfigured-model\b/iu
];
/** What the Codex and Claude interfaces print only while an agent is running or has acted. */
const ACTIVITY: readonly RegExp[] = [
    /\besc to interrupt\b/iu,
    /\bWorking \(\d/u,
    /^\s*[•⏺●]\s+(?:Ran|Edited|Explored|Read|Bash|Update|Write|Search)\b/mu
];

const SUMMARY: Readonly<Partial<Record<ObserveRuleCode, string>>> = {
    PANE_UNSUPPORTED_MODEL: 'the worker pane shows that its model was refused',
    ROUTE_MODEL_PLACEHOLDER: 'the worker route names a template model, not a real one',
    ROUTE_MODEL_MISSING: 'no worker route names this batch',
    ROUTE_DOCUMENT_INVALID: 'the worker routes could not be read',
    SESSION_ABSENT: 'the worker session does not exist and no outcome was recorded',
    OBSERVE_CAPTURE_FAILED: 'tmux did not give an answer about the worker session',
    PANE_IDLE_AFTER_DISPATCH: 'the worker pane shows no sign of activity'
};
const ROUTE_ATTENTION: readonly ObserveRuleCode[] = ['ROUTE_MODEL_PLACEHOLDER', 'ROUTE_MODEL_MISSING'];

export function judgeBatch(evidence: BatchEvidence): ObserveFinding {
    const {batchId, outcomeReported, tmux} = evidence;
    if (outcomeReported) return finding(evidence, 'ok', [], `${batchId}: the implementer recorded an outcome.`);
    const route = routeCodes(evidence.route);
    const pane = tmux.state === 'captured' ? judgePane(tmux.pane) : judgeMissingPane(tmux.state);
    const codes = [...route, ...pane.codes];
    const attention = pane.verdict === 'attention' || route.some((code) => ROUTE_ATTENTION.includes(code));
    const verdict = attention ? 'attention' : route.length > 0 ? 'unknown' : pane.verdict;
    const said = codes.map((code) => SUMMARY[code]).filter(Boolean).join('; ');
    return finding(evidence, verdict, codes, `${batchId}: ${said === '' ? 'the worker pane shows activity' : said}.`);
}

/** Whether a later look could still change the finding while a worker is starting. */
export function isUnsettled({codes}: ObserveFinding): boolean {
    return codes.length > 0 && codes.every((code) => code === 'PANE_IDLE_AFTER_DISPATCH' || code === 'OBSERVE_CAPTURE_FAILED');
}

interface PaneJudgement {
    readonly verdict: ObserveVerdict;
    readonly codes: readonly ObserveRuleCode[];
}

function judgePane({text}: PaneTail): PaneJudgement {
    if (text === '') return {verdict: 'attention', codes: ['PANE_IDLE_AFTER_DISPATCH']};
    const active = ACTIVITY.some((pattern) => pattern.test(text));
    const flat = text.replace(/\s+/gu, ' ');
    // An active worker may be quoting the phrase, so it is reported without an alarm.
    if (UNSUPPORTED_MODEL.some((pattern) => pattern.test(flat))) {
        return {verdict: active ? 'unknown' : 'attention', codes: ['PANE_UNSUPPORTED_MODEL']};
    }
    return active ? {verdict: 'ok', codes: []} : {verdict: 'unknown', codes: ['PANE_IDLE_AFTER_DISPATCH']};
}

function judgeMissingPane(state: 'absent' | 'unreadable'): PaneJudgement {
    return state === 'absent' ? {verdict: 'attention', codes: ['SESSION_ABSENT']}
        : {verdict: 'unknown', codes: ['OBSERVE_CAPTURE_FAILED']};
}

function routeCodes(evidence: RouteEvidence): readonly ObserveRuleCode[] {
    if (evidence.state === 'missing') return ['ROUTE_MODEL_MISSING'];
    if (evidence.state === 'invalid') return ['ROUTE_DOCUMENT_INVALID'];
    return isPlaceholderModel(evidence.route.model) ? ['ROUTE_MODEL_PLACEHOLDER'] : [];
}

function finding(
    evidence: BatchEvidence, verdict: ObserveVerdict, codes: readonly ObserveRuleCode[], summary: string
): ObserveFinding {
    return {verdict, codes, summary, recommendedOperatorSteps: verdict === 'ok' ? [] : operatorSteps(evidence, codes)};
}

/** Text for a person. No Watchtower code runs a step. */
function operatorSteps({laneSlug, batchId, session, tmux}: BatchEvidence, codes: readonly ObserveRuleCode[]): readonly string[] {
    const steps: string[] = [];
    if (tmux.state === 'captured') steps.push(`Look at the worker: tmux attach -t =${session}`);
    if (tmux.state === 'unreadable') steps.push('Run tmux list-sessions as the watching account and make tmux answer.');
    if (codes.includes('PANE_UNSUPPORTED_MODEL')) steps.push('Select a supported model in the worker interface, then let it continue.');
    if (codes.some((code) => code.startsWith('ROUTE_')) || codes.includes('PANE_UNSUPPORTED_MODEL')) {
        steps.push(`Correct the route file, then: wt coordinator dispatch routes --lane=${laneSlug} --routes=<path> --apply`);
    }
    if (codes.includes('SESSION_ABSENT')) {
        steps.push(`Check the checkout for work ${batchId} left. The watcher does not launch a dispatched batch again.`);
    }
    return steps;
}
