/**
 * The durable evidence a batch rollup is derived from.
 *
 * `status` is an L3 read service, so it declares the port and never opens the
 * pack index or the effect journal itself; `lane/` owns the adapter.
 */
import type {EffectJournalRecord} from '../../contracts/effects.js';
import type {ReadySetParams} from '../../contracts/scheduling.js';
import type {StatusLane} from './statusLaneTypes.js';

export type StatusBatchGraph = Pick<ReadySetParams, 'batchIndex' | 'dependencies' | 'repositoryClaims'>;

export interface StatusBatchEvidence {
    /** `null` when no activated pack index could be opened and verified. */
    readonly graph: StatusBatchGraph | null;
    /** `null` when the effect journal exists but cannot be trusted; an absent journal is empty. */
    readonly effects: readonly EffectJournalRecord[] | null;
    /** The account each routed batch is launched under. */
    readonly osUsers: ReadonlyMap<string, string>;
    /** The account this process observes tmux as. */
    readonly observer: string;
}

export interface StatusBatchEvidenceSource {
    read(lane: Pick<StatusLane, 'laneDir' | 'laneId'>): Promise<StatusBatchEvidence>;
}

export const unavailableBatchEvidence: StatusBatchEvidenceSource = Object.freeze({
    async read(): Promise<StatusBatchEvidence> {
        return {graph: null, effects: [], osUsers: new Map<string, string>(), observer: ''};
    }
});
