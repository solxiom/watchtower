/**
 * The bounded lane state the observer agent is given: identifiers, verdicts, and
 * codes. It holds no pane text, path, or credential, so nothing a worker printed
 * can reach the agent as an instruction.
 */
import type {WatchObserverRecordedPhase} from '../../../../contracts/watchObserver.js';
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
}

const MAX_BATCHES = 6;
const MAX_CODES = 6;

export function laneCard(
    lane: string, phase: WatchObserverRecordedPhase, queueDepth: number | null, observed: readonly ObservedBatch[]
): LaneCard {
    const urgentFirst = [...observed].sort((left, right) => Number(needsPerson(right)) - Number(needsPerson(left)));
    return {
        schemaVersion: 1, card: phase === 'attention' ? 'attention' : 'lane-state', lane, phase, queueDepth,
        batches: urgentFirst.slice(0, MAX_BATCHES).map(batchLine), omittedBatches: Math.max(0, observed.length - MAX_BATCHES)
    };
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
