/** Turns rule codes into the sentence and the steps an operator reads. No Watchtower code runs a step. */
import type {BatchEvidence} from './batchEvidence.js';
import type {ObserveFinding, ObserveRuleCode, ObserveVerdict} from './watchObserveContracts.js';

const SUMMARY: Readonly<Partial<Record<ObserveRuleCode, string>>> = {
    PANE_UNSUPPORTED_MODEL: 'the worker pane shows that its model was refused',
    ROUTE_MODEL_PLACEHOLDER: 'the worker route names a template model, not a real one',
    ROUTE_MODEL_MISSING: 'no worker route names this batch',
    ROUTE_DOCUMENT_INVALID: 'the worker routes could not be read',
    SESSION_ABSENT: 'the worker session does not exist',
    OBSERVE_CAPTURE_FAILED: 'tmux did not give an answer about the worker session',
    PANE_IDLE_AFTER_DISPATCH: 'the worker pane shows no sign of activity',
    LIFECYCLE_BLOCKED_STALE: 'the recorded blocker has waited past its grace period and no worker is acting on it',
    LIFECYCLE_HANDOFF_NO_REVIEWER: 'the handoff has no reviewer',
    LIFECYCLE_DISPATCH_ZOMBIE: 'the launch was verified but the worker is gone without an outcome'
};

export function ruleFinding(
    evidence: BatchEvidence, verdict: ObserveVerdict, codes: readonly ObserveRuleCode[], otherwise: string
): ObserveFinding {
    const {settled, unsettled} = evidence.otherReviewers;
    const said = [...codes.map((code) => SUMMARY[code]), ...!codes.includes('LIFECYCLE_HANDOFF_NO_REVIEWER') ? [] : [
        ...settled.map((name) => `${name} already answered an earlier handoff`),
        ...unsettled.map((name) => `${name} was not launched for this handoff`)
    ]].filter(Boolean).join('; ');
    return {
        verdict, codes, summary: `${evidence.batchId}: ${said === '' ? otherwise : said}.`,
        recommendedOperatorSteps: verdict === 'ok' ? [] : operatorSteps(evidence, codes)
    };
}

function operatorSteps({laneSlug, batchId, session, role, tmux, otherReviewers}: BatchEvidence, codes: readonly ObserveRuleCode[]): readonly string[] {
    const steps: string[] = [];
    if (tmux.state === 'captured' && session !== null) steps.push(`Look at the worker: tmux attach -t =${session}`);
    if (tmux.state === 'unreadable') steps.push('Run tmux list-sessions as the watching account and make tmux answer.');
    if (codes.includes('PANE_UNSUPPORTED_MODEL')) steps.push('Select a supported model in the worker interface, then let it continue.');
    if (codes.includes('LIFECYCLE_HANDOFF_NO_REVIEWER')) {
        for (const name of otherReviewers.settled) steps.push(`Close the finished reviewer session: tmux kill-session -t =${name}`);
        for (const name of otherReviewers.unsettled) {
            steps.push(`Look at tmux attach -t =${name}. No reviewer is launched while it exists; close it unless it reviews this handoff.`);
        }
        steps.push('Read reviewLaunches in WATCH_TICK, correct coordinator/reviewer-routes.json, and see WATCH_OBSERVER_REMEDY_REVIEW_RETRY.');
    }
    if (role === 'implementer' && (codes.some((code) => code.startsWith('ROUTE_')) || codes.includes('PANE_UNSUPPORTED_MODEL'))) {
        steps.push(`Correct the route file, then: wt coordinator dispatch routes --lane=${laneSlug} --routes=<path> --apply`);
    }
    if (codes.includes('LIFECYCLE_BLOCKED_STALE')) steps.push(`Resolve the blocker ${batchId} recorded, then continue its worker.`);
    if (role === 'implementer' && codes.includes('SESSION_ABSENT')) {
        steps.push(`Check the checkout for work ${batchId} left. The watcher does not launch a dispatched batch again.`);
    }
    return steps;
}

/** A remark about the observer or the lane instead of one batch. */
export function noticeFinding(verdict: ObserveVerdict, codes: readonly ObserveRuleCode[], summary: string): ObserveFinding {
    return {verdict, codes, summary, recommendedOperatorSteps: []};
}
