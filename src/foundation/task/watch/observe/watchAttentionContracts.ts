/**
 * The operator attention record (`docs/spec/v1.md` §11.4). It repeats an
 * observation that needs a person, with the launch it concerns and who made that
 * launch. It asks; it decides and authorizes nothing.
 */
import type {ObserveCode} from './watchObserveContracts.js';

export const WATCH_ATTENTION_PREFIX = 'WATCH_OPERATOR_ATTENTION';
export const WATCH_ATTENTION_PATH = 'reports/watch-operator-attention.jsonl';

/** `refused` changed nothing. After `uncertain`, the lane's effect journal holds the truth. */
export interface EscalationOutcome {
    readonly status: 'applied' | 'refused' | 'uncertain';
    readonly reason: string | null;
}

interface AttentionSubject {
    readonly schemaVersion: 1;
    readonly attentionId: string;
    readonly at: string;
    readonly laneId: string;
    readonly batchId: string | null;
    readonly dispatchEdgeId: string | null;
    readonly dispatcherRef: string | null;
    /** What made the watcher look. */
    readonly source: 'observation' | 'worker-signal';
    readonly signalId: string | null;
}

export interface AttentionRecord extends AttentionSubject {
    readonly event: 'attention';
    readonly observationId: string;
    readonly session: string | null;
    readonly codes: readonly ObserveCode[];
    readonly summary: string;
    readonly recommendedOperatorSteps: readonly string[];
    /** Reserved for a later delivery channel. Always `null` now. */
    readonly notifyChannel: null;
}

export interface EscalationRecord extends AttentionSubject {
    readonly event: 'escalation';
    /** The exact text given to `wt coordinator escalate --reason`. */
    readonly reasonText: string;
    readonly outcome: EscalationOutcome;
}

export type WatchAttention = AttentionRecord | EscalationRecord;

export function renderWatchAttention(record: WatchAttention): string {
    return `${WATCH_ATTENTION_PREFIX} ${JSON.stringify(record)}`;
}
