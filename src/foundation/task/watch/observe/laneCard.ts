/**
 * The bounded lane state the observer agent is given: identifiers, verdicts, and
 * codes. It holds no pane text, path, or credential, so nothing a worker printed
 * can reach the agent as an instruction. That includes the message of a signal,
 * which only the operator is shown.
 */
import type {WatchObserverRecordedPhase} from '../../../../contracts/watchObserver.js';
import type {DispatchEdge} from '../../../../contracts/watchDispatchEdges.js';
import type {SignalLine} from './SignalOutbox.js';
import type {WatchObservation} from './watchObserveContracts.js';

export interface ObservedBatch {
    readonly observation: WatchObservation;
    readonly edge: DispatchEdge | null;
}

export interface LaneCard {
    readonly schemaVersion: 1;
    /** Of a typed card only. */
    readonly cardId?: string;
    readonly card: 'attention' | 'lane-state';
    readonly lane: string;
    readonly phase: WatchObserverRecordedPhase;
    /** `null` when the coordinator queue could not be read. */
    readonly queueDepth: number | null;
    readonly batches: readonly object[];
    readonly omittedBatches: number;
    /** Agents that said they stopped, oldest first. Each is told once. */
    readonly workerSignals: readonly SignalLine[];
    readonly omittedSignals: number;
    /** Announced outcomes a person was told are missing, for as long as they are. */
    readonly owedOutcomes: readonly SignalLine[];
    readonly omittedOutcomes: number;
}

const MAX_BATCHES = 6;
const MAX_SIGNALS = 8;
const MAX_OWED = 4;
const MAX_CODES = 6;

export function laneCard(
    lane: string, phase: WatchObserverRecordedPhase, queueDepth: number | null, observed: readonly ObservedBatch[],
    signals: readonly SignalLine[], owed: readonly SignalLine[]
): LaneCard {
    const urgentFirst = [...observed].sort((left, right) => Number(needsPerson(right)) - Number(needsPerson(left)));
    return {
        schemaVersion: 1, card: phase === 'attention' || owed.length > 0 ? 'attention' : 'lane-state', lane, phase, queueDepth,
        batches: urgentFirst.slice(0, MAX_BATCHES).map(batchLine), omittedBatches: Math.max(0, observed.length - MAX_BATCHES),
        workerSignals: signals, omittedSignals: 0,
        owedOutcomes: owed.slice(0, MAX_OWED), omittedOutcomes: Math.max(0, owed.length - MAX_OWED)
    };
}

export interface FittedCard {
    readonly line: string;
    /** The signals it holds, oldest first. The newest wait for the next card. */
    readonly signals: readonly SignalLine[];
    /** Whether state had to be left out, which `omittedBatches` and `omittedOutcomes` count. */
    readonly trimmed: boolean;
}

/** The card as one line of at most `room` characters: one signal comes first, then the lane's state. `null` when nothing useful fits. */
export function fitCard(card: LaneCard, room: number): FittedCard | null {
    const signals = card.workerSignals.slice(0, MAX_SIGNALS);
    const batches = [...card.batches];
    const owed = [...card.owedOutcomes];
    for (;;) {
        const line = JSON.stringify({
            ...card, batches, omittedBatches: card.omittedBatches + card.batches.length - batches.length,
            workerSignals: signals, omittedSignals: card.omittedSignals + card.workerSignals.length - signals.length,
            owedOutcomes: owed, omittedOutcomes: card.omittedOutcomes + card.owedOutcomes.length - owed.length
        });
        if (line.length <= room) return {line, signals, trimmed: batches.length < card.batches.length || owed.length < card.owedOutcomes.length};
        if (signals.length > 1) signals.pop();
        else if (batches.length + owed.length === 0) return null;
        else (batches.length > 0 ? batches : owed).pop();
    }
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
