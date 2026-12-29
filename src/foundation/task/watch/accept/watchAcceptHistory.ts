/**
 * What the effect journal already proves about one `accept` event.
 *
 * Each attempt runs under its own cycle ID, because an invocation envelope is
 * single-use per idempotency key. The ID names the event, so the journal alone
 * says which attempts belong to it and which event accepted a batch.
 */
import type {EffectJournalRecord} from '../../../../contracts/effects.js';
import {nodeEffectFileSystem, readEffectJournal} from '../../../effect/index.js';
import {unendedPush} from '../../../gitAcceptance/index.js';

type AcceptEffect = 'record-acceptance' | 'publish-commits';

const CYCLE = /^watch-accept-(.+)-\d+$/u;

export function acceptCycleId(eventId: string, attempt: number): string {
    return `watch-accept-${eventId}-${attempt}`;
}

/** Journaled attempts of one effect for one event; a refusal before the journal is not an attempt. */
export function acceptAttempts(laneDir: string, eventId: string, effect: AcceptEffect): number {
    return new Set(recordsOf(laneDir)
        .filter((record) => record.payload.effect === effect && acceptingEvent(record) === eventId)
        .map(({correlationId}) => correlationId)).size;
}

/** Events whose own acceptance effect was verified; a replay belongs to the event that recorded it. */
export function recordedAcceptEvents(laneDir: string): ReadonlySet<string> {
    return new Set(recordsOf(laneDir)
        .filter(({payload}) => payload.effect === 'record-acceptance' && payload.phase === 'verified')
        .map(acceptingEvent).filter((eventId) => eventId !== null));
}

/** Repositories whose push for this event was verified. */
export function publishedRepositories(laneDir: string, eventId: string): ReadonlySet<string> {
    return new Set(recordsOf(laneDir)
        .filter((record) => record.payload.effect === 'publish-commits' && record.payload.phase === 'verified' && acceptingEvent(record) === eventId)
        .flatMap(({payload}) => [...payload.targetIds]));
}

/**
 * Whether an earlier push for this event may still be running. The effect journal alone
 * answers, so a crash, a lost record, and a push of an older release count as yes.
 */
export function mayStillPush(laneDir: string, eventId: string, repositoryId: string): boolean {
    return unendedPush(recordsOf(laneDir).filter((record) => acceptingEvent(record) === eventId), repositoryId) !== null;
}

function acceptingEvent({correlationId}: EffectJournalRecord): string | null {
    return CYCLE.exec(correlationId)?.[1] ?? null;
}

function recordsOf(laneDir: string): readonly EffectJournalRecord[] {
    return readEffectJournal(laneDir, nodeEffectFileSystem).records;
}
