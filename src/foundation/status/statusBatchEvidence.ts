/**
 * The durable evidence a batch rollup is derived from, and the reductions that
 * turn effect-journal history into per-batch facts.
 *
 * `status` is an L3 read service, so it declares the port and never opens the
 * pack index or the effect journal itself; `lane/` owns the adapter.
 */
import {createHash} from 'node:crypto';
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

/** Independent reviewer tmux name, one per handoff (`<prefix>-review-<batchId>-<osUser>-h<8 hex>`). */
export function reviewSessionName(prefix: string, batchId: string, osUser: string, handoffEventId: string): string {
    return `${unboundReviewSessionName(prefix, batchId, osUser)}-${reviewHandoffToken(handoffEventId)}`;
}

/** The name without a handoff, as older releases and operators create it. */
export function unboundReviewSessionName(prefix: string, batchId: string, osUser: string): string {
    return `${prefix}-review-${batchId}-${osUser}`;
}

export function reviewHandoffToken(handoffEventId: string): string {
    return `h${createHash('sha256').update(handoffEventId, 'utf8').digest('hex').slice(0, 8)}`;
}

/** An account name, then optionally the handoff. */
const REVIEW_TAIL = /^-([a-z_][a-z0-9_-]*?)(?:-(h[a-f0-9]{8}))?$/u;

/** Parses a live reviewer session when `batchId` is a known batch id set member. */
export function parseReviewSession(
    prefix: string, sessionName: string, batchIds: ReadonlySet<string>
): {readonly batchId: string; readonly osUser: string; readonly handoffToken: string | null} | null {
    const head = `${prefix}-review-`;
    if (!sessionName.startsWith(head)) return null;
    const tail = sessionName.slice(head.length);
    for (const batchId of [...batchIds].sort((left, right) => right.length - left.length)) {
        if (!tail.startsWith(batchId)) continue;
        const rest = tail.slice(batchId.length);
        if (rest.length === 0) return {batchId, osUser: '', handoffToken: null};
        if (!rest.startsWith('-')) continue;
        const [, osUser, handoffToken = null] = REVIEW_TAIL.exec(rest) ?? [];
        if (osUser !== undefined) return {batchId, osUser, handoffToken};
    }
    return null;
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
/** Reviewer auto-launch uses the same effect type but a different policy; it must not govern implementer dispatch. */
export function isImplementerDispatchLaunch(record: EffectJournalRecord): boolean {
    return record.payload.effect === 'dispatch-batch' && record.policyVersion !== 'watch-auto-review-v1';
}

export function governingLaunch(effects: readonly EffectJournalRecord[], batchId: string): StatusBatchLaunch | null {
    const launches = new Map<string, StatusBatchLaunch>();
    for (const record of effects) {
        const {eventId, at, payload} = record;
        if (!isImplementerDispatchLaunch(record) || !payload.targetIds.includes(batchId)) continue;
        const startedAt = launches.get(payload.idempotencyKey)?.startedAt ?? at;
        launches.set(payload.idempotencyKey, {phase: payload.phase, eventId, startedAt});
    }
    const newestFirst = [...launches.values()].reverse();
    return newestFirst.find(isUnresolved) ?? newestFirst.find(({phase}) => phase === 'verified') ?? newestFirst[0] ?? null;
}
