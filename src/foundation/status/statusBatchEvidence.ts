/**
 * The durable evidence a batch rollup is derived from, and the reductions that
 * turn effect-journal history into per-batch facts.
 *
 * `status` is an L3 read service, so it declares the port and never opens the
 * pack index or the effect journal itself; `lane/` owns the adapter.
 */
import type {EffectJournalRecord, EffectPhase} from '../../contracts/effects.js';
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

export interface StatusBatchLaunch {
    readonly phase: EffectPhase;
    readonly eventId: string;
    /** When this launch began; a worker event older than it describes an earlier attempt. */
    readonly startedAt: string;
}

/** The session a dispatched batch runs in (`coordinator-automation.md` §14.1). */
export function batchSessionName(prefix: string, batchId: string): string {
    return `${prefix}-batch-${batchId}`;
}

/** Accepted batches and the event that proved each; only a verified effect counts. */
export function verifiedAcceptances(effects: readonly EffectJournalRecord[]): ReadonlyMap<string, EffectJournalRecord> {
    return new Map(effects
        .filter(({payload}) => payload.effect === 'record-acceptance' && payload.phase === 'verified')
        .flatMap(record => record.payload.targetIds.map(batchId => [batchId, record] as const)));
}

export function isUnresolved(launch: StatusBatchLaunch | null): boolean {
    return launch !== null && launch.phase !== 'verified' && launch.phase !== 'failed';
}

/**
 * The launch that governs a batch. An idempotency key's last record is its
 * outcome; an unresolved launch outranks a verified one, which outranks a
 * failure, exactly as the watcher judges whether it may launch again.
 */
export function governingLaunch(effects: readonly EffectJournalRecord[], batchId: string): StatusBatchLaunch | null {
    const launches = new Map<string, StatusBatchLaunch>();
    for (const {eventId, at, payload} of effects) {
        if (payload.effect !== 'dispatch-batch' || !payload.targetIds.includes(batchId)) continue;
        const startedAt = launches.get(payload.idempotencyKey)?.startedAt ?? at;
        launches.set(payload.idempotencyKey, {phase: payload.phase, eventId, startedAt});
    }
    const newestFirst = [...launches.values()].reverse();
    return newestFirst.find(isUnresolved) ?? newestFirst.find(({phase}) => phase === 'verified') ?? newestFirst[0] ?? null;
}
