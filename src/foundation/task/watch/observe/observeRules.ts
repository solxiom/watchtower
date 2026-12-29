/**
 * Layer 1, first half: what a route and a visible pane say about a worker that
 * still owes an outcome.
 *
 * It names known launch failures and otherwise stays undecided: `ok` needs a sign
 * that the worker is active, and never means the work is good or accepted.
 */
import {isPlaceholderModel} from './observeRoute.js';
import type {BatchEvidence, SessionEvidence} from './batchEvidence.js';
import type {PaneTail} from './paneEvidence.js';
import type {ObserveFinding, ObserveRuleCode, ObserveVerdict} from './watchObserveContracts.js';

/** Up to 80 characters of one sentence; a dot inside a model name does not end it. */
const UNSUPPORTED_MODEL: readonly RegExp[] = [
    /\bmodel\b(?:[^.]|\.(?=\S)){0,80}\b(?:is|are) not (?:supported|available|found)\b/iu,
    /\bmodel\b(?:[^.]|\.(?=\S)){0,80}\bdoes not exist\b/iu,
    /\b(?:unsupported|unknown|invalid) model\b/iu,
    /\bissue with the selected model\b/iu,
    /\bmodel_not_found\b/iu,
    /\bconfigured-model\b/iu
];
/** What the Codex and Claude interfaces print only while an agent is running. */
const RUNNING: readonly RegExp[] = [/\besc to interrupt\b/iu, /\bWorking \(\d/u];
/** What they print once an agent has acted. It stays on the screen after the agent stops. */
const ACTED = /^\s*[•⏺●]\s+(?:Ran|Edited|Explored|Read|Bash|Update|Write|Search)\b/mu;
const ROUTE_ATTENTION: readonly ObserveRuleCode[] = ['ROUTE_MODEL_PLACEHOLDER', 'ROUTE_MODEL_MISSING'];

export interface RuleJudgement {
    readonly verdict: ObserveVerdict;
    readonly codes: readonly ObserveRuleCode[];
}

export function judgeWorker(evidence: BatchEvidence): RuleJudgement {
    const route = routeCodes(evidence);
    const pane = judgeSession(evidence.tmux);
    const attention = pane.verdict === 'attention' || route.some((code) => ROUTE_ATTENTION.includes(code));
    return {verdict: attention ? 'attention' : route.length > 0 ? 'unknown' : pane.verdict, codes: [...route, ...pane.codes]};
}

/** What a session shows, without a route or a batch. */
export function judgeSession(tmux: SessionEvidence): RuleJudgement {
    return tmux.state === 'captured' ? judgePane(tmux.pane) : judgeMissingPane(tmux.state);
}

/** Whether a later look could still change the finding while a worker is starting. */
export function isUnsettled({codes}: ObserveFinding): boolean {
    return codes.length > 0 && codes.every((code) => code === 'PANE_IDLE_AFTER_DISPATCH' || code === 'OBSERVE_CAPTURE_FAILED');
}

export function isRunning({text}: PaneTail): boolean {
    return RUNNING.some((pattern) => pattern.test(text));
}

function judgePane(pane: PaneTail): RuleJudgement {
    const {text} = pane;
    if (text === '') return {verdict: 'attention', codes: ['PANE_IDLE_AFTER_DISPATCH']};
    const active = isRunning(pane) || ACTED.test(text);
    const flat = text.replace(/\s+/gu, ' ');
    // An active worker may be quoting the phrase, so it is reported without an alarm.
    if (UNSUPPORTED_MODEL.some((pattern) => pattern.test(flat))) {
        return {verdict: active ? 'unknown' : 'attention', codes: ['PANE_UNSUPPORTED_MODEL']};
    }
    return active ? {verdict: 'ok', codes: []} : {verdict: 'unknown', codes: ['PANE_IDLE_AFTER_DISPATCH']};
}

function judgeMissingPane(state: Exclude<SessionEvidence['state'], 'captured'>): RuleJudgement {
    return state === 'absent' ? {verdict: 'attention', codes: ['SESSION_ABSENT']}
        : {verdict: 'unknown', codes: ['OBSERVE_CAPTURE_FAILED']};
}

/** A reviewer may be started by hand, so only an implementer must have a route. */
function routeCodes({role, route}: BatchEvidence): readonly ObserveRuleCode[] {
    if (route.state === 'missing') return role === 'implementer' ? ['ROUTE_MODEL_MISSING'] : [];
    if (route.state === 'invalid') return ['ROUTE_DOCUMENT_INVALID'];
    return isPlaceholderModel(route.route.model) ? ['ROUTE_MODEL_PLACEHOLDER'] : [];
}
