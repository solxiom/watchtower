/**
 * Per-batch facts reduced from effect-journal records: which launch governs a
 * batch, and which batches a verified effect accepted. Pure; callers read the journal.
 */
import {isLaunchProfile, type EffectJournalRecord, type EffectPhase, type LaunchProfile} from '../../contracts/effects.js';

export interface BatchLaunch {
    readonly phase: EffectPhase;
    readonly eventId: string;
    /** When this launch began; a worker event older than it describes an earlier attempt. */
    readonly startedAt: string;
}

/** Accepted batches and the event that proved each; only a verified effect counts. */
export function verifiedAcceptances(effects: readonly EffectJournalRecord[]): ReadonlyMap<string, EffectJournalRecord> {
    return new Map(effects
        .filter(({payload}) => payload.effect === 'record-acceptance' && payload.phase === 'verified')
        .flatMap(record => record.payload.targetIds.map(batchId => [batchId, record] as const)));
}

export function isUnresolved(launch: BatchLaunch | null): boolean {
    return launch !== null && launch.phase !== 'verified' && launch.phase !== 'failed';
}

/** Reviewer auto-launch uses the same effect type but a different policy; it must not govern implementer dispatch. */
export function isImplementerDispatchLaunch(record: EffectJournalRecord): boolean {
    return record.payload.effect === 'dispatch-batch' && record.policyVersion !== 'watch-auto-review-v1';
}

/**
 * The launch that governs a batch. An idempotency key's last record is its
 * outcome; an unresolved launch outranks a verified one, which outranks a
 * failure, exactly as the watcher judges whether it may launch again.
 */
export function governingLaunch(effects: readonly EffectJournalRecord[], batchId: string): BatchLaunch | null {
    const launches = new Map<string, BatchLaunch>();
    for (const record of effects) {
        const {eventId, at, payload} = record;
        if (!isImplementerDispatchLaunch(record) || !payload.targetIds.includes(batchId)) continue;
        const startedAt = launches.get(payload.idempotencyKey)?.startedAt ?? at;
        launches.set(payload.idempotencyKey, {phase: payload.phase, eventId, startedAt});
    }
    const newestFirst = [...launches.values()].reverse();
    return newestFirst.find(isUnresolved) ?? newestFirst.find(({phase}) => phase === 'verified') ?? newestFirst[0] ?? null;
}

/**
 * What the launch that governs a batch started: the account that implemented it, whatever its
 * route says now. `null` when a person launched it, or an older release that recorded no profile.
 */
export function implementerLaunch(effects: readonly EffectJournalRecord[], batchId: string): LaunchProfile | null {
    const governing = governingLaunch(effects, batchId);
    if (governing === null || governing.phase === 'failed') return null;
    return effects.filter(({eventId}) => eventId === governing.eventId).map(({payload}) => payload.launch).find(isLaunchProfile) ?? null;
}

/** What the watcher started as the reviewer session of this name. */
export function reviewerLaunch(effects: readonly EffectJournalRecord[], batchId: string, session: string): LaunchProfile | null {
    return effects.filter((record) => record.payload.effect === 'dispatch-batch' && !isImplementerDispatchLaunch(record)
        && record.payload.targetIds.includes(batchId))
        .map(({payload}) => payload.launch).filter(isLaunchProfile).filter((launch) => launch.session === session).at(-1) ?? null;
}
