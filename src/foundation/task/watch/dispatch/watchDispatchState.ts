/**
 * Replaces every fact the lane can prove for itself in a capsule's recorded
 * state, so an authorization is judged against the lane as it is now.
 *
 * Live facts only narrow the capsule: holds and claims are added, a batch that
 * is no longer pending loses that status, and the pack identity is the pinned
 * generation's. Predecessor evidence, endpoint pool, and capacity stay as the
 * capsule attests them, because the lane records no live source for them.
 *
 * Every read is synchronous: the same function runs again under the lane lock.
 */
import type {EffectJournalRecord, EffectPhase} from '../../../../contracts/effects.js';
import {nodeEffectFileSystem, readActiveRevision, readEffectJournal} from '../../../effect/index.js';
import {readHoldDocument} from '../../../lane/coordinator/hold/index.js';
import {nodeQueueFileSystem, readQueueDocument} from '../../../lane/coordinator/queue/index.js';
import type {ValidationContext} from '../../../proposal/index.js';
import {evaluateClaimConflict, isImplementerDispatchLaunch, registerBatchClaims} from '../../../scheduling/index.js';
import {verifiedAcceptedTargets} from '../watchJournalReaders.js';
import type {DispatchPack} from './watchDispatchPack.js';

export type DispatchPhase = 'none' | 'failed' | 'in-doubt' | 'dispatched';

export interface LiveStateInput {
    readonly laneDir: string;
    readonly laneId: string;
    readonly batchId: string;
    readonly pack: DispatchPack;
    readonly now: Date;
}

type Claim = ValidationContext['activeClaims'][number];
type Hold = ValidationContext['activeHolds'][number];
type Batches = ValidationContext['laneState']['batches'];

export function readDispatchPhase(laneDir: string, batchId: string): DispatchPhase {
    return dispatchPhase(readEffectJournal(laneDir, nodeEffectFileSystem).records, batchId);
}

/** Batches whose launch was verified. Acceptance is a separate fact. */
export function dispatchedBatches(laneDir: string, batchIds: readonly string[]): readonly string[] {
    const {records} = readEffectJournal(laneDir, nodeEffectFileSystem);
    return batchIds.filter((batchId) => dispatchPhase(records, batchId) === 'dispatched');
}

/** Launches of this batch that provably failed; each needs a new proposal before a retry. */
export function failedDispatchKeys(laneDir: string, batchId: string): readonly string[] {
    return [...latestRecords(readEffectJournal(laneDir, nodeEffectFileSystem).records, batchId)]
        .filter(([, {payload}]) => payload.phase === 'failed').map(([key]) => key).sort();
}

/** The last record of each unproven launch of this batch, and the journal position they were read at. */
export interface InDoubtDispatch {
    readonly records: readonly EffectJournalRecord[];
    readonly nextSequence: number;
}

export function readInDoubtDispatch(laneDir: string, batchId: string): InDoubtDispatch {
    const {records, nextSequence} = readEffectJournal(laneDir, nodeEffectFileSystem);
    return {nextSequence, records: [...latestRecords(records, batchId).values()].filter(({payload}) => isUnproven(payload.phase))};
}

export function overlayLiveState(capsule: ValidationContext, live: LiveStateInput): ValidationContext {
    const {records} = readEffectJournal(live.laneDir, nodeEffectFileSystem);
    const accepted = verifiedAcceptedTargets(live.laneDir);
    const {packSealId, manifestDigest} = live.pack.identity;
    const activeSeal = readActiveRevision(live.laneDir, nodeEffectFileSystem)?.activeSeal ?? packSealId;
    const completed = records.filter(({payload}) => payload.phase === 'verified').map(({payload}) => payload.idempotencyKey);
    return {
        ...capsule, laneId: live.laneId, now: live.now.toISOString(),
        // An activated revision the pinned generation does not carry must fail the envelope binding.
        packIndex: {packSealId: activeSeal, activeSeal, manifestDigest},
        journalState: {completedIdempotencyKeys: new Set([...capsule.journalState.completedIdempotencyKeys, ...completed])},
        laneState: {...capsule.laneState, batches: liveBatches(capsule.laneState.batches, live.pack, records, accepted)},
        activeClaims: [...capsule.activeClaims, ...inFlightClaims(live, records, accepted)],
        activeHolds: [...capsule.activeHolds, ...liveHolds(live)]
    };
}

/** Phases of one idempotency key are appended in order, so its last record is its outcome. */
function latestRecords(records: readonly EffectJournalRecord[], batchId: string): ReadonlyMap<string, EffectJournalRecord> {
    return new Map(records
        // A reviewer launch is the same effect; its fate is `reviewAttempts.ts`'s to judge.
        .filter((record) => isImplementerDispatchLaunch(record) && record.payload.targetIds.includes(batchId))
        .map((record) => [record.payload.idempotencyKey, record]));
}

function isUnproven(phase: EffectPhase): boolean {
    return phase !== 'verified' && phase !== 'failed';
}

function dispatchPhase(records: readonly EffectJournalRecord[], batchId: string): DispatchPhase {
    const phases = [...latestRecords(records, batchId).values()].map(({payload}) => payload.phase);
    if (phases.some(isUnproven)) return 'in-doubt';
    if (phases.includes('verified')) return 'dispatched';
    return phases.length > 0 ? 'failed' : 'none';
}

function liveBatches(
    recorded: Batches, pack: DispatchPack, records: readonly EffectJournalRecord[], accepted: ReadonlySet<string>
): Batches {
    return Object.fromEntries([...pack.batches.keys()].map((batchId) => {
        const phase = dispatchPhase(records, batchId);
        const live = accepted.has(batchId) ? 'accepted' : phase === 'none' || phase === 'failed' ? 'pending' : phase;
        // A batch the capsule does not list was not part of what was authorized.
        const status = live === 'pending' ? recorded[batchId]?.status ?? 'unlisted' : live;
        return [batchId, {batchId, status}];
    }));
}

/** A dispatched batch holds its repository claims until its acceptance is verified. */
function inFlightClaims(
    live: LiveStateInput, records: readonly EffectJournalRecord[], accepted: ReadonlySet<string>
): readonly Claim[] {
    const own = registerBatchClaims(live.batchId, live.laneId, live.pack.claims);
    return [...live.pack.batches.keys()]
        .filter((other) => other !== live.batchId && !accepted.has(other))
        .filter((other) => ['dispatched', 'in-doubt'].includes(dispatchPhase(records, other)))
        .filter((other) => !evaluateClaimConflict(own, registerBatchClaims(other, live.laneId, live.pack.claims)).proceed)
        .map((other) => ({claimId: `dispatch:${other}`, targetIds: [live.batchId]}));
}

/** Scoped holds, blocker holds, and queued work that outranks a routine dispatch (§14). */
function liveHolds({laneDir, laneId, batchId, now}: LiveStateInput): readonly Hold[] {
    const scoped = readHoldDocument(laneDir, laneId, nodeQueueFileSystem).holds
        .filter((hold) => Date.parse(hold.expiresAt) > now.getTime())
        .map((hold) => ({holdId: hold.holdId, scope: hold.scope}));
    const queue = readQueueDocument(laneDir, laneId, nodeQueueFileSystem);
    const blockers = queue.holds.map((hold) => ({
        holdId: `blocker:${hold.blockerId}`, scope: hold.scope === 'lane' ? [batchId] : hold.batchIds
    }));
    const triggers = queue.entries
        .filter(({trigger}) => trigger.triggerClass === 'safety-escalation' || trigger.batchId === batchId)
        .map(({triggerId}) => ({holdId: `trigger:${triggerId}`, scope: [batchId]}));
    return [...scoped, ...blockers, ...triggers].map((hold) => ({...hold, status: 'active' as const}));
}
