/**
 * Takes one look at a batch: evidence, then the rules, then the configured model
 * for what the rules left undecided. A failure is itself a finding.
 */
import type {WatchObserverModelProfile} from '../../../../contracts/watchObserver.js';
import type {WatchObserverConfig} from '../../../parsing/index.js';
import type {BatchEvidence} from './batchEvidence.js';
import {judgeBatch} from './lifecycleRules.js';
import type {Look} from './ObservationRecorder.js';
import {noticeFinding} from './observeFinding.js';
import {isUnsettled} from './observeRules.js';
import {boundedLine, type ObserveCode, type ObserveFinding, type ObserveTrigger} from './watchObserveContracts.js';

export interface BatchLooksOptions {
    readonly evidence: {read(batchId: string, tailBytes: number, reviewRefusal: string | null): Promise<BatchEvidence>};
    readonly model: {read(
        profile: WatchObserverModelProfile, trigger: ObserveTrigger, evidence: BatchEvidence, rules: ObserveFinding, cancellation: AbortSignal
    ): Promise<ObserveFinding | null>};
    readonly clock: {now(): Date};
    /** Resolves after the delay, or early when cancelled. */
    readonly pause: (milliseconds: number, cancellation: AbortSignal) => Promise<void>;
}

export interface LookRequest {
    readonly config: WatchObserverConfig;
    readonly trigger: ObserveTrigger;
    readonly batchId: string;
    /** Why the latest pass refused to launch this batch's reviewer. */
    readonly reviewRefusal: string | null;
    /** When the latest pass began. */
    readonly passAt: string;
    readonly cancellation: AbortSignal;
}

/** A starting worker is looked at this many times before silence is reported. */
const LAUNCH_PROBES = 3;

export class BatchLooks {
    /** The model's last answer per batch, reused while the pane and the rule codes are unchanged. */
    private readonly answers = new Map<string, {readonly basis: string; readonly finding: ObserveFinding}>();

    constructor(private readonly options: BatchLooksOptions) {}

    async take(request: LookRequest): Promise<Look> {
        const {config, trigger, batchId, cancellation} = request;
        let evidence: BatchEvidence | null = null;
        try {
            evidence = await this.probe(request);
            const rules = this.judge(request, evidence);
            const {tmux} = evidence;
            if (config.model === null || rules.verdict !== 'unknown' || tmux.state !== 'captured' || cancellation.aborted) {
                return {finding: rules, layer: 'rules', evidence};
            }
            const basis = [tmux.pane.ref.sha256, ...rules.codes].join();
            const known = this.answers.get(batchId);
            const answer = known?.basis === basis ? known.finding
                : await this.options.model.read(config.model, trigger, evidence, rules, cancellation);
            if (answer === null) return {finding: withCode(rules, 'OBSERVE_MODEL_UNAVAILABLE'), layer: 'rules', evidence};
            this.answers.set(batchId, {basis, finding: answer});
            return {finding: answer, layer: 'model', evidence};
        } catch (error) {
            const message = boundedLine(error instanceof Error ? error.message : String(error), 200);
            return {finding: noticeFinding('unknown', ['OBSERVE_FAILED'], `${batchId}: the observation failed: ${message}`), layer: 'rules', evidence};
        }
    }

    /** One look, or for a new worker up to three spaced ones that end as soon as a rule decides. */
    private async probe(request: LookRequest): Promise<BatchEvidence> {
        const {config, trigger, batchId, reviewRefusal, cancellation} = request;
        const read = () => this.options.evidence.read(batchId, config.tailBytes, reviewRefusal);
        if (trigger !== 'post-dispatch') return await read();
        for (let remaining = LAUNCH_PROBES - 1; ; remaining -= 1) {
            await this.options.pause(config.delaySec * 1000, cancellation);
            const seen = await read();
            if (remaining === 0 || cancellation.aborted || !isUnsettled(this.judge(request, seen))) return seen;
        }
    }

    private judge({config: {graceMin, sessionAlert}, passAt}: LookRequest, evidence: BatchEvidence): ObserveFinding {
        return judgeBatch(evidence, {now: this.options.clock.now(), graceMs: graceMin * 60_000, sessionAlert, passAt});
    }
}

function withCode(finding: ObserveFinding, code: ObserveCode): ObserveFinding {
    return {...finding, codes: [...finding.codes, code]};
}
