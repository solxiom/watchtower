/**
 * What follows from a look: the guarded edge is marked, the operator is told, a
 * review retry may be allowed, and the observer agent and `wt status` learn the
 * lane's state.
 *
 * Every step runs on the observer's own chain after the mechanical pass. A step
 * that fails is contained, so none can stop another or delay the watcher.
 */
import type {WatchObserverRecordedPhase, WatchObserverState} from '../../../../contracts/watchObserver.js';
import type {DispatchEdge} from '../../../../contracts/watchDispatchEdges.js';
import type {WatchObserverConfig} from '../../../parsing/index.js';
import type {DispatchEdgeLedger} from '../guard/DispatchEdgeLedger.js';
import type {WatchSink} from '../WatchAttachment.js';
import type {BatchEvidence} from './batchEvidence.js';
import type {AttentionNotifier} from './AttentionNotifier.js';
import {laneCard, needsPerson, type ObservedBatch} from './laneCard.js';
import type {ObserverAgent, ObserverAgentState, ObserverAgentTarget} from './ObserverAgent.js';
import type {ObservedPass, WatchObservation} from './watchObserveContracts.js';

export interface ObserverAutomationOptions {
    readonly laneSlug: string;
    readonly ledger: Pick<DispatchEdgeLedger, 'reconcile' | 'mark'>;
    readonly notifier: Pick<AttentionNotifier, 'notify' | 'settle'>;
    readonly agent: Pick<ObserverAgent, 'keep'>;
    /** `null` when the lane keeps no agent. */
    readonly agentTarget: (config: WatchObserverConfig) => ObserverAgentTarget | null;
    readonly queueDepth: () => number;
    readonly writeState: (state: WatchObserverState) => void;
    readonly clock: {now(): Date};
}

export class ObserverAutomation {
    private readonly latest = new Map<string | null, ObservedBatch>();
    private readonly retries = new Set<string>();
    /** The next batch, while it needs a person before it can start. */
    private stalled: ObservedBatch | null = null;
    /** Signals answered since the last beat. */
    private signals: readonly WatchObservation[] = [];

    constructor(private readonly options: ObserverAutomationOptions) {}

    /** Batches whose review launch may be tried again on the next pass. */
    reviewRetries(): ReadonlySet<string> {
        return new Set(this.retries);
    }

    agentSession(config: WatchObserverConfig): string | null {
        return this.options.agentTarget(config)?.session ?? null;
    }

    /** Opens and releases edges for what this pass launched and what workers recorded. */
    reconcile({inFlight, reviews}: ObservedPass): void {
        const relaunched = new Set(reviews.filter(({status}) => status === 'launched').map(({batchId}) => batchId));
        contain(() => { this.options.ledger.reconcile(inFlight ?? [], relaunched); });
        for (const batchId of this.latest.keys()) {
            if (batchId !== null && inFlight !== null && !inFlight.includes(batchId)) this.forget(batchId);
        }
    }

    async recorded(sink: WatchSink, config: WatchObserverConfig, observation: WatchObservation, edge: DispatchEdge | null): Promise<void> {
        const {batchId, verdict, codes} = observation;
        const {ledger, notifier} = this.options;
        this.latest.set(batchId, {observation, edge});
        if (batchId !== null) this.retries.delete(batchId);
        if (verdict === 'ok') notifier.settle(batchId);
        if (edge !== null && verdict !== 'unknown') contain(() => { ledger.mark(edge.edgeId, verdict === 'ok' ? 'active' : 'attention'); });
        if (verdict !== 'attention') return;
        await notifier.notify(sink, config.notify, observation, edge).catch(() => undefined);
        if (batchId !== null && config.reviewRetry && codes.includes('LIFECYCLE_HANDOFF_NO_REVIEWER')) this.retries.add(batchId);
    }

    /** The look a signal caused. It counts as a look at the batch only when the batch waits for that session. */
    async signalled(sink: WatchSink, config: WatchObserverConfig, observation: WatchObservation, evidence: BatchEvidence | null): Promise<void> {
        this.signals = [...this.signals, observation];
        if (evidence !== null) return await this.recorded(sink, config, observation, evidence.edge);
        if (observation.verdict === 'attention') await this.options.notifier.notify(sink, config.notify, observation, null).catch(() => undefined);
    }

    /** What auto-advance said about a batch that is not in flight, so no look at a session covers it. */
    async advanced(sink: WatchSink, config: WatchObserverConfig, observation: WatchObservation): Promise<void> {
        this.settleAdvance();
        if (observation.verdict !== 'attention') return;
        this.stalled = {observation, edge: null};
        await this.options.notifier.notify(sink, config.notify, observation, null).catch(() => undefined);
    }

    settleAdvance(): void {
        if (this.stalled !== null) this.options.notifier.settle(this.stalled.observation.batchId);
        this.stalled = null;
    }

    /** The lane itself is healthy again. */
    settleLane(): void {
        this.forget(null);
    }

    /** Refreshes the state file and the agent. `null` when the lane keeps no agent. */
    async beat(config: WatchObserverConfig, {inFlight}: ObservedPass): Promise<ObserverAgentState | null> {
        const observed = [...this.latest.values(), ...this.stalled === null ? [] : [this.stalled]];
        const signals = this.signals;
        this.signals = [];
        const asked = signals.some(({verdict}) => verdict === 'attention');
        const phase: WatchObserverRecordedPhase = asked || observed.some(needsPerson) ? 'attention'
            : inFlight !== null && inFlight.length > 0 ? 'watching' : 'idle';
        contain(() => { this.options.writeState({schemaVersion: 1, at: this.options.clock.now().toISOString(), phase}); });
        const target = this.options.agentTarget(config);
        if (target === null) return null;
        return await this.options.agent.keep(target, laneCard(this.options.laneSlug, phase, this.queueDepth(), observed, signals)).catch(() => 'failed' as const);
    }

    private forget(batchId: string | null): void {
        this.latest.delete(batchId);
        if (batchId !== null) this.retries.delete(batchId);
        this.options.notifier.settle(batchId);
    }

    private queueDepth(): number | null {
        try {
            return this.options.queueDepth();
        } catch {
            return null;
        }
    }
}

function contain(step: () => void): void {
    try { step(); } catch { /* The next pass repeats every step. */ }
}
