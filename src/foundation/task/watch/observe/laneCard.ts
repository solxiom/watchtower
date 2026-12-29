/**
 * The bounded lane state the observer agent is given: identifiers, verdicts, and
 * codes. It holds no pane text, path, or credential, so nothing a worker printed
 * can reach the agent as an instruction. That includes the message of a signal,
 * which only the operator is shown.
 */
import {MAX_OBSERVER_LINE, type WatchObserverRecordedPhase} from '../../../../contracts/watchObserver.js';
import type {DispatchEdge} from '../../../../contracts/watchDispatchEdges.js';
import type {WatchObservation} from './watchObserveContracts.js';

export interface ObservedBatch {
    readonly observation: WatchObservation;
    readonly edge: DispatchEdge | null;
}

export interface LaneCard {
    readonly schemaVersion: 1;
    readonly card: 'attention' | 'lane-state';
    readonly lane: string;
    readonly phase: WatchObserverRecordedPhase;
    /** `null` when the coordinator queue could not be read. */
    readonly queueDepth: number | null;
    readonly batches: readonly object[];
    readonly omittedBatches: number;
    /** Agents that said they stopped, oldest first. Each is told once. */
    readonly workerSignals: readonly object[];
    readonly omittedSignals: number;
}

const MAX_BATCHES = 6;
const MAX_CODES = 6;

export function laneCard(
    lane: string, phase: WatchObserverRecordedPhase, queueDepth: number | null, observed: readonly ObservedBatch[],
    signals: readonly WatchObservation[]
): LaneCard {
    const urgentFirst = [...observed].sort((left, right) => Number(needsPerson(right)) - Number(needsPerson(left)));
    return {
        schemaVersion: 1, card: phase === 'attention' ? 'attention' : 'lane-state', lane, phase, queueDepth,
        batches: urgentFirst.slice(0, MAX_BATCHES).map(batchLine), omittedBatches: Math.max(0, observed.length - MAX_BATCHES),
        workerSignals: signals.map(signalLine), omittedSignals: 0
    };
}

/** The card as one line the agent's session accepts. The oldest signals give way first. */
export function cardLine(card: LaneCard): string {
    const line = JSON.stringify(card);
    return line.length <= MAX_OBSERVER_LINE || card.workerSignals.length === 0 ? line
        : cardLine({...card, workerSignals: card.workerSignals.slice(1), omittedSignals: card.omittedSignals + 1});
}

export function needsPerson({observation}: ObservedBatch): boolean {
    return observation.verdict === 'attention';
}

function batchLine({observation: {batchId, session, verdict, codes, dispatchEdgeId}, edge}: ObservedBatch): object {
    return {
        batchId, role: edge?.downstream.role ?? null, session, verdict, codes: codes.slice(0, MAX_CODES),
        dispatchEdgeId, dispatcherRef: edge?.dispatcherRef ?? null
    };
}

function signalLine({batchId, session, verdict, workerSignal}: WatchObservation): object {
    return {signalId: workerSignal?.signalId, role: workerSignal?.role, reason: workerSignal?.reason, batchId, session, verdict};
}
