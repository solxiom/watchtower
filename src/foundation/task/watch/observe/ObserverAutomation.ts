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
import {noticeFinding} from './observeFinding.js';
import type {SignalLine, SignalOutbox} from './SignalOutbox.js';
import type {ObserveFinding, ObservedPass, WatchObservation} from './watchObserveContracts.js';

const AGENT_UNAVAILABLE = noticeFinding('unknown', ['OBSERVE_AGENT_UNAVAILABLE'], 'The observer agent session could not be started or reached.');
const AGENT_BACKLOG = noticeFinding('attention', ['OBSERVE_AGENT_BACKLOG'],
    'The observer agent has taken no card for many passes although worker signals wait for it. Attach to it: a draft or a dialog may be open. While a terminal is attached, its width limits the cards, so detach again.');
const AGENT_FINDINGS: Readonly<Partial<Record<ObserverAgentState, ObserveFinding>>> = {
    failed: AGENT_UNAVAILABLE,
    mismatched: noticeFinding('attention', ['OBSERVE_AGENT_MISMATCH'],
        'The observer agent session was not started with the configured model by this release, so it gets no cards. End that session; the watcher then starts a new one.'),
    unconfirmed: noticeFinding('unknown', ['OBSERVE_AGENT_UNCONFIRMED'],
        'The observer agent did not show the last card as submitted, so its signals stay undelivered. A draft may be left in its input; a later card repeats them.')
};
const OUTBOX_REBUILT = noticeFinding('unknown', ['OBSERVE_OUTBOX_REBUILT'],
    'The note of what the observer agent was told was lost, so it hears every answered worker signal again.');
/** Passes without a card before a person should look why. */
const BACKLOG_BEATS = 20;

export interface ObserverAutomationOptions {
    readonly laneSlug: string;
    readonly ledger: Pick<DispatchEdgeLedger, 'reconcile' | 'mark'>;
    readonly notifier: Pick<AttentionNotifier, 'notify' | 'settle'>;
    readonly agent: Pick<ObserverAgent, 'keep'>;
    readonly outbox: SignalOutbox;
    /** Announced outcomes that a person was told are missing. */
    readonly unrecorded: () => readonly SignalLine[];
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
    /** Beats in a row in which signals waited and the agent took none. */
    private stuck = 0;
    private agentState: ObserverAgentState | null = null;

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

    /** Before a signal is settled, so that its delivery can be proved. Throws when it cannot. A lane without an agent delivers nothing. */
    openOutbox(config: WatchObserverConfig): void {
        if (this.options.agentTarget(config) !== null) this.options.outbox.open();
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

    /** Refreshes the state file and the agent. Returns what went wrong with the agent since the last beat. */
    async beat(config: WatchObserverConfig, {inFlight}: ObservedPass, live: () => WatchObserverConfig | null): Promise<readonly ObserveFinding[]> {
        const observed = [...this.latest.values(), ...this.stalled === null ? [] : [this.stalled]];
        const asked = this.signals.some(({verdict}) => verdict === 'attention');
        const phase: WatchObserverRecordedPhase = asked || observed.some(needsPerson) ? 'attention'
            : inFlight !== null && inFlight.length > 0 ? 'watching' : 'idle';
        this.signals = [];
        contain(() => { this.options.writeState({schemaVersion: 1, at: this.options.clock.now().toISOString(), phase}); });
        const {agent, agentTarget, laneSlug, outbox, unrecorded} = this.options;
        const target = agentTarget(config);
        if (target === null) {
            contain(() => { outbox.withdraw(); });
            return [];
        }
        const permitted = (): boolean => {
            const current = live();
            return current !== null && JSON.stringify(agentTarget(current)) === JSON.stringify(target);
        };
        let waiting: readonly SignalLine[] = [];
        contain(() => { waiting = outbox.waiting(); });
        const {state, delivered} = await agent.keep(target, laneCard(laneSlug, phase, this.queueDepth(), observed, waiting, unrecorded()), permitted)
            .catch(() => ({state: 'failed' as const, delivered: []}));
        contain(() => { outbox.delivered(delivered); });
        const finding = state === 'mismatched' && this.agentState === state ? undefined : AGENT_FINDINGS[state];
        this.agentState = state;
        return [...finding === undefined ? [] : [finding], ...this.outboxFindings(waiting.length > 0 && delivered.length === 0)];
    }

    private outboxFindings(isStuck: boolean): readonly ObserveFinding[] {
        this.stuck = isStuck ? this.stuck + 1 : 0;
        return [...this.stuck === BACKLOG_BEATS ? [AGENT_BACKLOG] : [], ...this.options.outbox.takeRebuilt() ? [OUTBOX_REBUILT] : []];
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
