/**
 * The advisory lane observer of one foreground attachment (`docs/spec/v1.md`
 * §11.4, "Lane observation (non-authoritative)").
 *
 * The mechanical cycle tells it what a pass saw and continues at once: looks run
 * on this class's own chain, so a slow tmux or model delays no poll, and a
 * failure becomes an `unknown` observation instead of a failed stage. It holds
 * no effect, authorization, or journal capability; a report line is its only
 * output. Stopping aborts the waits and the model call and settles the chain.
 */
import type {WatchSink} from '../WatchAttachment.js';
import type {Look, ObservationRecorder} from './ObservationRecorder.js';
import {ObserveConfigError, type ObserveConfig, type ObserveModelProfile} from './observeConfig.js';
import {isUnsettled, judgeBatch, type BatchEvidence} from './observeRules.js';
import {
    boundedLine, type ObserveCode, type ObserveFinding, type ObservedPass, type ObserveTrigger, type WatchObservation,
    type WatchObservePointer, type WatchPassObserver
} from './watchObserveContracts.js';

export interface WatchLaneObserverOptions {
    /** Read on every pass, so an edit applies without a new attachment. `null` when disabled. */
    readonly config: () => ObserveConfig | null;
    readonly evidence: {read(batchId: string, tailBytes: number): Promise<BatchEvidence>};
    readonly model: {read(
        profile: ObserveModelProfile, trigger: ObserveTrigger, evidence: BatchEvidence, rules: ObserveFinding, cancellation: AbortSignal
    ): Promise<ObserveFinding | null>};
    readonly recorder: Pick<ObservationRecorder, 'record'>;
    /** Resolves after the delay, or early when cancelled. */
    readonly pause: (milliseconds: number, cancellation: AbortSignal) => Promise<void>;
}

interface Attachment {
    readonly sink: WatchSink;
    readonly cancellation: AbortSignal;
}

/** A starting worker is looked at this many times before silence is reported. */
const LAUNCH_PROBES = 3;

export class WatchLaneObserver implements WatchPassObserver {
    private attachment: Attachment | null = null;
    private chain: Promise<void> = Promise.resolve();
    private pending = 0;
    private baselined = false;
    private passes = 0;
    private refusedConfig: string | null = null;
    private last: WatchObservePointer | null = null;
    /** The model's last answer per batch, reused while the pane and the rule codes are unchanged. */
    private readonly answers = new Map<string, {readonly basis: string; readonly finding: ObserveFinding}>();

    constructor(private readonly options: WatchLaneObserverOptions) {}

    start(sink: WatchSink): () => Promise<void> {
        const abort = new AbortController();
        this.attachment = {sink, cancellation: abort.signal};
        return async () => {
            abort.abort();
            await this.chain;
        };
    }

    afterPass(pass: ObservedPass): WatchObservePointer | null {
        const attachment = this.attachment;
        if (attachment === null || attachment.cancellation.aborted) return null;
        const config = this.readConfig(attachment);
        if (config === null) return null;
        this.schedule(attachment, config, pass);
        return this.last;
    }

    private schedule(attachment: Attachment, config: ObserveConfig, {inFlight, launched}: ObservedPass): void {
        const running = (inFlight ?? []).filter((batchId) => batchId !== launched);
        this.passes += 1;
        if (!this.baselined) {
            this.baselined = true;
            this.passes = 0;
            if (running.length > 0) this.enqueue(attachment, config, 'attach', running);
            else this.enqueueNotice(attachment, 'attach', inFlight === null
                ? notice('unknown', ['OBSERVE_IN_FLIGHT_UNKNOWN'], 'The ready set was not computed, so no batch could be observed.')
                : notice('ok', [], 'No dispatched batch was in flight at attach.'));
        } else if (this.passes >= config.everyPasses && running.length > 0 && this.pending === 0) {
            this.passes = 0;
            this.enqueue(attachment, config, 'heartbeat', running);
        }
        if (launched !== null) this.enqueue(attachment, config, 'post-dispatch', [launched]);
    }

    /** An unusable setting is reported once until it changes. An unreadable file enables nothing. */
    private readConfig(attachment: Attachment): ObserveConfig | null {
        try {
            const config = this.options.config();
            this.refusedConfig = null;
            return config;
        } catch (error) {
            if (error instanceof ObserveConfigError && error.message !== this.refusedConfig) {
                this.refusedConfig = error.message;
                this.enqueueNotice(attachment, this.baselined ? 'heartbeat' : 'attach',
                    notice('unknown', ['OBSERVE_CONFIG_INVALID'], error.message));
            }
            return null;
        }
    }

    private enqueue(attachment: Attachment, config: ObserveConfig, trigger: ObserveTrigger, batchIds: readonly string[]): void {
        this.run(async () => {
            const records: WatchObservation[] = [];
            for (const batchId of batchIds) {
                const look = await this.look(config, trigger, batchId, attachment.cancellation);
                if (attachment.cancellation.aborted) return;
                records.push(this.options.recorder.record(attachment.sink, trigger, batchId, look));
            }
            this.point(records);
        });
    }

    private enqueueNotice({sink, cancellation}: Attachment, trigger: ObserveTrigger, finding: ObserveFinding): void {
        this.run(async () => {
            if (cancellation.aborted) return;
            this.point([this.options.recorder.record(sink, trigger, null, {finding, layer: 'rules', evidence: null})]);
        });
    }

    /** Looks never overlap and never reject into the mechanical pass. */
    private run(task: () => Promise<void>): void {
        this.pending += 1;
        this.chain = this.chain.then(task).catch(() => undefined).finally(() => { this.pending -= 1; });
    }

    private async look(config: ObserveConfig, trigger: ObserveTrigger, batchId: string, cancellation: AbortSignal): Promise<Look> {
        let evidence: BatchEvidence | null = null;
        try {
            evidence = await this.probe(config, trigger, batchId, cancellation);
            const rules = judgeBatch(evidence);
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
            return {finding: notice('unknown', ['OBSERVE_FAILED'], `${batchId}: the observation failed: ${message}`), layer: 'rules', evidence};
        }
    }

    /** One look, or for a new worker up to three spaced ones that end as soon as a rule decides. */
    private async probe(
        {delaySec, tailBytes}: ObserveConfig, trigger: ObserveTrigger, batchId: string, cancellation: AbortSignal
    ): Promise<BatchEvidence> {
        const {evidence, pause} = this.options;
        if (trigger !== 'post-dispatch') return await evidence.read(batchId, tailBytes);
        for (let remaining = LAUNCH_PROBES - 1; ; remaining -= 1) {
            await pause(delaySec * 1000, cancellation);
            const read = await evidence.read(batchId, tailBytes);
            if (remaining === 0 || cancellation.aborted || !isUnsettled(judgeBatch(read))) return read;
        }
    }

    /** Of several batches observed together, the tick points at one that needs attention. */
    private point(records: readonly WatchObservation[]): void {
        const chosen = records.find(({verdict}) => verdict === 'attention') ?? records.at(-1);
        if (chosen !== undefined) this.last = {observationId: chosen.observationId, verdict: chosen.verdict};
    }
}

function notice(verdict: ObserveFinding['verdict'], codes: readonly ObserveCode[], summary: string): ObserveFinding {
    return {verdict, codes, summary, recommendedOperatorSteps: []};
}

function withCode(finding: ObserveFinding, code: ObserveCode): ObserveFinding {
    return {...finding, codes: [...finding.codes, code]};
}
