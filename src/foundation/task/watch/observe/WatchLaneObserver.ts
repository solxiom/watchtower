/**
 * The advisory lane observer of one foreground attachment (`docs/spec/v1.md`
 * §11.4, "Lane observation (non-authoritative)").
 *
 * The mechanical cycle tells it what a pass saw and continues at once: looks run
 * in `ObserverTurns`, so a slow tmux or model delays no poll, and a failure becomes
 * an `unknown` observation instead of a failed stage. Every step reads the lane's
 * settings when it begins, so nothing that was queued before a change still acts on the
 * old ones. It holds no effect, authorization, or journal capability;
 * `ObserverAutomation` owns what follows from a look. Stopping aborts the waits and the
 * model call and settles the steps.
 */
import {WatchObserverConfigError, type WatchObserverConfig} from '../../../parsing/index.js';
import type {WatchSink} from '../WatchAttachment.js';
import type {AdvanceRemarks} from './AdvanceRemarks.js';
import type {BatchLooks} from './BatchLooks.js';
import type {ObservationRecorder} from './ObservationRecorder.js';
import {noticeFinding as notice} from './observeFinding.js';
import type {ObserverAutomation} from './ObserverAutomation.js';
import {ObserverTurns, type WaitingPass} from './ObserverTurns.js';
import type {
    ObserveFinding, ObservedPass, ObserveTrigger, WatchObservation, WatchObservePointer, WatchPassObserver
} from './watchObserveContracts.js';
import type {WorkerSignalRound} from './WorkerSignalRound.js';

export interface WatchLaneObserverOptions {
    /** Read for every step, so an edit applies without a new attachment. `null` when disabled. */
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

const NO_RETRIES: ReadonlySet<string> = new Set();

export class WatchLaneObserver implements WatchPassObserver {
    private attachment: Attachment | null = null;
    private readonly turns = new ObserverTurns((turn) => { this.process(turn); });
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
            await this.turns.idle();
        };
    }

    /** Resolves once nothing that was observed so far waits for a look. */
    async idle(): Promise<void> {
        await this.turns.idle();
    }

    afterPass(pass: ObservedPass): WatchObservePointer | null {
        const attachment = this.attachment;
        if (attachment === null || attachment.cancellation.aborted) return null;
        const config = this.readConfig(attachment);
        this.agent = config === null ? null : this.options.automation.agentSession(config);
        if (config === null) {
            this.turns.discard();
            return null;
        }
        this.refusals = new Map(pass.reviews.filter(({status}) => status === 'refused')
            .map(({batchId, reason}) => [batchId, reason ?? 'WATCH_REVIEW_LAUNCH_FAILED']));
        this.turns.offer(pass);
        return this.last;
    }

    /** The setting is read again here, because turning it off must stop a retry that was already allowed. */
    reviewRetries(): ReadonlySet<string> {
        try {
            return this.options.config()?.reviewRetry === true ? this.options.automation.reviewRetries() : NO_RETRIES;
        } catch {
            return NO_RETRIES;
        }
    }

    agentSession(): string | null {
        return this.agent;
    }

    /** Every step of the passes that waited, in one bounded turn. Slow work delays the next turn and never drops one. */
    private process(turn: WaitingPass): void {
        const {attachment} = this;
        if (attachment === null || attachment.cancellation.aborted) return;
        const {pass} = turn;
        const {automation, signals, advances} = this.options;
        this.step(attachment, async () => { automation.reconcile(pass); });
        // Before the lifecycle looks: an agent that asked waits for no launch probe.
        this.step(attachment, async (config) => { this.point(await signals.run({...attachment, config, live: () => this.current(attachment), pass})); });
        this.step(attachment, async (config) => { this.point(await advances.run({...attachment, config, pass})); });
        this.step(attachment, async (config) => { await this.look(attachment, config, turn); });
        this.step(attachment, async (config) => {
            for (const finding of await automation.beat(config, pass, () => this.current(attachment))) this.remark(attachment, 'heartbeat', finding);
        });
    }

    /** Runs with the settings as they are when its turn comes, and not at all when the observer is off by then. */
    private step(attachment: Attachment, run: (config: WatchObserverConfig) => Promise<void>): void {
        this.turns.add(async () => {
            const config = this.current(attachment);
            if (config !== null) await run(config);
        });
    }

    private async look(attachment: Attachment, config: WatchObserverConfig, {pass, launched, count}: WaitingPass): Promise<void> {
        const {inFlight, at} = pass;
        const running = (inFlight ?? []).filter((batchId) => !launched.includes(batchId));
        this.passes += count;
        if (!this.baselined) {
            this.baselined = true;
            this.passes = 0;
            if (running.length > 0) await this.lookAt(attachment, 'attach', running, at);
            else this.point([this.remark(attachment, 'attach', inFlight === null
                ? notice('unknown', ['OBSERVE_IN_FLIGHT_UNKNOWN'], 'The ready set was not computed, so no batch could be observed.')
                : notice('ok', [], 'No dispatched batch was in flight at attach.'))]);
        } else if (this.passes >= config.everyPasses && running.length > 0) {
            this.passes = 0;
            await this.checkWatcher(attachment, config).catch(() => undefined);
            await this.lookAt(attachment, 'heartbeat', running, at);
        }
        if (launched.length > 0) await this.lookAt(attachment, 'post-dispatch', launched, at);
    }

    /** A look takes seconds, so the settings are read again before anything follows from it. */
    private async lookAt(attachment: Attachment, trigger: ObserveTrigger, batchIds: readonly string[], passAt: string): Promise<void> {
        const {looks, recorder, automation} = this.options;
        const records: WatchObservation[] = [];
        for (const batchId of batchIds) {
            const config = this.current(attachment);
            if (config === null) return;
            const look = await looks.take({
                config, trigger, batchId, passAt, reviewRefusal: this.refusals.get(batchId) ?? null, cancellation: attachment.cancellation
            });
            const now = this.current(attachment);
            if (now === null) return;
            const record = recorder.record(attachment.sink, trigger, batchId, look);
            records.push(record);
            await automation.recorded(attachment.sink, now, record, look.evidence?.edge ?? null);
        }
        this.point(records);
    }

    /** This process also misses its own heartbeats, for example while the machine sleeps. */
    private async checkWatcher(attachment: Attachment, config: WatchObserverConfig): Promise<void> {
        const {automation, watcherStale} = this.options;
        if (!watcherStale()) return automation.settleLane();
        const finding = notice('attention', ['LIFECYCLE_WATCHER_STALE'], 'The watcher heartbeat is older than two intervals while work is in flight.');
        await automation.recorded(attachment.sink, config, this.remark(attachment, 'heartbeat', finding), null);
    }

    private current(attachment: Attachment): WatchObserverConfig | null {
        return attachment.cancellation.aborted ? null : this.readConfig(attachment);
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
                const finding = notice('unknown', ['OBSERVE_CONFIG_INVALID'], error.message);
                this.turns.add(async () => { this.point([this.remark(attachment, this.baselined ? 'heartbeat' : 'attach', finding)]); });
            }
            return null;
        }
    }

    private remark({sink}: Attachment, trigger: ObserveTrigger, finding: ObserveFinding): WatchObservation {
        return this.options.recorder.record(sink, trigger, null, {finding, layer: 'rules', evidence: null});
    }

    /** Of several batches observed together, the tick points at one that needs attention. */
    private point(records: readonly WatchObservation[]): void {
        const chosen = records.find(({verdict}) => verdict === 'attention') ?? records.at(-1);
        if (chosen !== undefined) this.last = {observationId: chosen.observationId, verdict: chosen.verdict};
    }
}
