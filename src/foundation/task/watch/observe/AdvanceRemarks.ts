/**
 * Turns the report of the auto-advance stage into an observation, once per
 * distinct problem. It reads the report only: it cannot authorize or dispatch.
 */
import type {WatchObserverConfig} from '../../../parsing/index.js';
import {isPublicationCode, needsAttention, type AdvanceCode, type AdvanceReport} from '../advance/laneAdvanceContracts.js';
import type {WatchSink} from '../WatchAttachment.js';
import type {ObservationRecorder} from './ObservationRecorder.js';
import type {ObserverAutomation} from './ObserverAutomation.js';
import type {ObserveFinding, ObservedPass, WatchObservation} from './watchObserveContracts.js';

export interface AdvanceRemarksOptions {
    readonly laneSlug: string;
    readonly recorder: Pick<ObservationRecorder, 'recordDurably'>;
    readonly automation: Pick<ObserverAutomation, 'advanced' | 'settleAdvance'>;
}

export interface AdvanceRemarkRequest {
    readonly sink: WatchSink;
    readonly config: WatchObserverConfig;
    readonly pass: ObservedPass;
    readonly cancellation: AbortSignal;
}

const SUMMARY: Readonly<Record<AdvanceCode, string>> = {
    LIFECYCLE_ADVANCE_PAUSED: 'the batch is ready, and auto-advance is paused',
    LIFECYCLE_ADVANCE_AUTHORIZE_FAILED: 'the batch is ready, and its dispatch could not be authorized',
    LIFECYCLE_ADVANCE_ROUTE_UNPLANNED: 'the batch is ready, and no usable route is planned for it',
    LIFECYCLE_ADVANCE_PACK_DRIFT: 'the batch is ready, and the pack or its sources changed since they were accepted',
    LIFECYCLE_ADVANCE_PUBLISH_STUCK: 'accepted commits are still not published',
    LIFECYCLE_ADVANCE_PUBLISH_UNKNOWN: 'the record of unpublished commits cannot be read, so nothing proves that all are published',
    LIFECYCLE_ADVANCE_READY_NO_DISPATCH: 'the batch is authorized, and its dispatch was refused',
    WATCH_PUBLISH_INTERACTIVE_BLOCKED: 'the push needs a credential that only a person can give',
    LIFECYCLE_ADVANCE_OK: 'the lane advanced and dispatched the batch'
};

export class AdvanceRemarks {
    /** The problem that was recorded, and the one the operator was told; they differ while the report cannot be written. */
    private last: string | null = null;
    private told: string | null = null;

    constructor(private readonly options: AdvanceRemarksOptions) {}

    async run({sink, config, pass: {advance}, cancellation}: AdvanceRemarkRequest): Promise<readonly WatchObservation[]> {
        if (cancellation.aborted) return [];
        const codes = advance?.codes ?? [];
        if (advance === undefined || advance === null || codes.length === 0) {
            this.last = null;
            this.told = null;
            this.options.automation.settleAdvance();
            return [];
        }
        const batchId = codes.some((code) => !isPublicationCode(code)) ? advance.batchId : advance.publication?.batchId ?? null;
        const problem = JSON.stringify([batchId, codes, advance.reason]);
        if (problem === this.last) return [];
        const finding = findingOf(this.options.laneSlug, batchId, advance);
        const {record, durable} = this.options.recorder.recordDurably(sink, 'advance', batchId, {finding, layer: 'rules', evidence: null});
        if (this.told !== problem) await this.options.automation.advanced(sink, config, record);
        this.told = problem;
        if (durable) this.last = problem;
        return [record];
    }
}

function findingOf(laneSlug: string, batchId: string | null, {codes, reason, detail}: AdvanceReport): ObserveFinding {
    const said = codes.map((code) => SUMMARY[code]).join('; ');
    const why = reason === null ? '' : ` ${reason}${detail === null ? '' : `: ${detail}`}`;
    return {
        verdict: codes.some(needsAttention) ? 'attention' : 'ok', codes, summary: `${batchId ?? 'lane'}: ${said}.${why}`,
        recommendedOperatorSteps: codes.flatMap((code) => steps(code, laneSlug))
    };
}

function steps(code: AdvanceCode, lane: string): readonly string[] {
    const preview = `Check the correction without writing: wt lane advance dry-run --lane=${lane}`;
    switch (code) {
        case 'LIFECYCLE_ADVANCE_OK': return [];
        case 'LIFECYCLE_ADVANCE_PAUSED': return [`Continue when you are ready: wt lane advance resume --lane=${lane}`];
        case 'LIFECYCLE_ADVANCE_ROUTE_UNPLANNED':
            return ['Complete coordinator/endpoints.json for the words of model-plan.md, or route the batch in coordinator/dispatch-routes.json.', preview];
        case 'LIFECYCLE_ADVANCE_AUTHORIZE_FAILED':
            return ['Correct what the summary names, or authorize the batch yourself with wt coordinator dispatch authorize.', preview];
        case 'LIFECYCLE_ADVANCE_PACK_DRIFT':
            return ['Restore the accepted bytes, or accept a new pack revision. No setting makes the watcher dispatch over this drift.'];
        case 'LIFECYCLE_ADVANCE_READY_NO_DISPATCH': return ['Read dispatch in WATCH_TICK and resolve its reason.'];
        case 'WATCH_PUBLISH_INTERACTIVE_BLOCKED':
            return ['Load the key into the ssh-agent whose SSH_AUTH_SOCK wt watch was started with (ssh-add), or push the branch yourself.'];
        case 'LIFECYCLE_ADVANCE_PUBLISH_UNKNOWN':
            return ['Inspect coordinator/journal/coordinator-events.jsonl, and compare the accepted branches with their remotes.'];
        case 'LIFECYCLE_ADVANCE_PUBLISH_STUCK':
            return ['If the reason is WATCH_PUBLISH_PROCESS_LEFT, first end what is left of the earlier push.', 'Push the accepted branch from its checkout. Check that git push works there without asking for anything.'];
    }
}
