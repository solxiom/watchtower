/**
 * The advisory lane observer of one foreground attachment (`docs/spec/v1.md`
 * §11.4, "Lane observation (non-authoritative)").
 *
 * The mechanical cycle tells it what a pass saw and continues at once: looks run
 * on this class's own chain, so a slow tmux or model delays no poll, and a
 * failure becomes an `unknown` observation instead of a failed stage. It holds
 * no effect, authorization, or journal capability; `ObserverAutomation` owns what
 * follows from a look. Stopping aborts the waits and the model call and settles
 * the chain.
 */
import {WatchObserverConfigError, type WatchObserverConfig} from '../../../parsing/index.js';
import type {WatchSink} from '../WatchAttachment.js';
import type {ObservationRecorder} from './ObservationRecorder.js';
import type {BatchLooks} from './BatchLooks.js';
import type {ObserverAutomation} from './ObserverAutomation.js';
import type {AdvanceRemarks} from './AdvanceRemarks.js';
import type {WorkerSignalRound} from './WorkerSignalRound.js';
import {noticeFinding as notice} from './observeFinding.js';
import type {
    ObserveFinding, ObservedPass, ObserveTrigger, WatchObservation, WatchObservePointer, WatchPassObserver
} from './watchObserveContracts.js';

export interface WatchLaneObserverOptions {
    /** Read on every pass, so an edit applies without a new attachment. `null` when disabled. */
    readonly config: () => WatchObserverConfig | null;
    readonly looks: Pick<BatchLooks, 'take'>;
    readonly recorder: Pick<ObservationRecorder, 'record'>;
    readonly automation: ObserverAutomation;
    readonly signals: Pick<WorkerSignalRound, 'run'>;
    readonly advances: Pick<AdvanceRemarks, 'run'>;
    /** Whether the previous heartbeat is older than two intervals. */
    readonly watcherStale: () => boolean;
}

interface Attachment {
    readonly sink: WatchSink;
    readonly cancellation: AbortSignal;
}

export class WatchLaneObserver implements WatchPassObserver {
    private attachment: Attachment | null = null;
    private chain: Promise<void> = Promise.resolve();
    private pending = 0;
    private baselined = false;
    private passes = 0;
    private refusedConfig: string | null = null;
    private last: WatchObservePointer | null = null;
    private agent: string | null = null;
    /** Why each waiting handoff got no reviewer, as the latest pass reported it. */
    private refusals: ReadonlyMap<string, string> = new Map();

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
        this.agent = config === null ? null : this.options.automation.agentSession(config);
        if (config === null) return null;
        this.refusals = new Map(pass.reviews.filter(({status}) => status === 'refused')
            .map(({batchId, reason}) => [batchId, reason ?? 'WATCH_REVIEW_LAUNCH_FAILED']));
        const free = this.pending === 0;
        this.run(async () => { this.options.automation.reconcile(pass); });
        // Before the lifecycle looks: an agent that asked waits for no launch probe.
        if (free) this.run(async () => { this.point(await this.options.signals.run({...attachment, config, pass})); });
        this.run(async () => { this.point(await this.options.advances.run({...attachment, config, pass})); });
        this.schedule(attachment, config, pass, free);
        if (free) this.beat(attachment, config, pass);
        return this.last;
    }

    reviewRetries(): ReadonlySet<string> {
        return this.options.automation.reviewRetries();
    }

    agentSession(): string | null {
        return this.agent;
    }

    private schedule(attachment: Attachment, config: WatchObserverConfig, pass: ObservedPass, free: boolean): void {
        const {inFlight} = pass;
        const launched = [...pass.launched === null ? [] : [pass.launched],
            ...pass.reviews.filter(({status}) => status === 'launched').map(({batchId}) => batchId)];
        const running = (inFlight ?? []).filter((batchId) => !launched.includes(batchId));
        this.passes += 1;
        if (!this.baselined) {
            this.baselined = true;
            this.passes = 0;
            if (running.length > 0) this.enqueue(attachment, config, 'attach', running, pass.at);
            else this.enqueueNotice(attachment, 'attach', inFlight === null
                ? notice('unknown', ['OBSERVE_IN_FLIGHT_UNKNOWN'], 'The ready set was not computed, so no batch could be observed.')
                : notice('ok', [], 'No dispatched batch was in flight at attach.'));
        } else if (this.passes >= config.everyPasses && running.length > 0 && free) {
            this.passes = 0;
            this.checkWatcher(attachment, config);
            this.enqueue(attachment, config, 'heartbeat', running, pass.at);
        }
        if (launched.length > 0) this.enqueue(attachment, config, 'post-dispatch', launched, pass.at);
    }

    /** An unusable setting is reported once until it changes. An unreadable file enables nothing. */
    private readConfig(attachment: Attachment): WatchObserverConfig | null {
        try {
            const config = this.options.config();
            this.refusedConfig = null;
            return config;
        } catch (error) {
            if (error instanceof WatchObserverConfigError && error.message !== this.refusedConfig) {
                this.refusedConfig = error.message;
                this.enqueueNotice(attachment, this.baselined ? 'heartbeat' : 'attach',
                    notice('unknown', ['OBSERVE_CONFIG_INVALID'], error.message));
            }
            return null;
        }
    }

    private enqueue(
        attachment: Attachment, config: WatchObserverConfig, trigger: ObserveTrigger, batchIds: readonly string[], passAt: string
    ): void {
        this.run(async () => {
            const records: WatchObservation[] = [];
            for (const batchId of batchIds) {
                const look = await this.options.looks.take({
                    config, trigger, batchId, passAt, reviewRefusal: this.refusals.get(batchId) ?? null, cancellation: attachment.cancellation
                });
                if (attachment.cancellation.aborted) return;
                const record = this.options.recorder.record(attachment.sink, trigger, batchId, look);
                records.push(record);
                await this.options.automation.recorded(attachment.sink, config, record, look.evidence?.edge ?? null);
            }
            this.point(records);
        });
    }

    /** This process also misses its own heartbeats, for example while the machine sleeps. */
    private checkWatcher({sink}: Attachment, config: WatchObserverConfig): void {
        const {automation, recorder, watcherStale} = this.options;
        this.run(async () => {
            if (!watcherStale()) return automation.settleLane();
            const finding = notice('attention', ['LIFECYCLE_WATCHER_STALE'], 'The watcher heartbeat is older than two intervals while work is in flight.');
            await automation.recorded(sink, config, recorder.record(sink, 'heartbeat', null, {finding, layer: 'rules', evidence: null}), null);
        });
    }

    private beat({sink, cancellation}: Attachment, config: WatchObserverConfig, pass: ObservedPass): void {
        this.run(async () => {
            if (cancellation.aborted || await this.options.automation.beat(config, pass) !== 'failed') return;
            const finding = notice('unknown', ['OBSERVE_AGENT_UNAVAILABLE'], 'The observer agent session could not be started or reached.');
            this.options.recorder.record(sink, 'heartbeat', null, {finding, layer: 'rules', evidence: null});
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

    /** Of several batches observed together, the tick points at one that needs attention. */
    private point(records: readonly WatchObservation[]): void {
        const chosen = records.find(({verdict}) => verdict === 'attention') ?? records.at(-1);
        if (chosen !== undefined) this.last = {observationId: chosen.observationId, verdict: chosen.verdict};
    }
}
