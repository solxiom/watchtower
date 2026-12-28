/**
 * Read-only views of the lane's authoritative journals for one mechanical tick.
 *
 * Cycle history needs a `RuntimeEventReader`. The derived SQLite journal index is
 * optional on a lane and may lag its journal, so these adapters page the JSONL
 * itself through the two accepted readers: the bounded window reader for
 * coordinator events and CA-10's reader for effect events. Neither the record
 * grammar nor an integrity rule is restated here.
 */
import {join} from 'node:path';
import type {DurableEvent, DurableEventPage} from '../../../contracts/runtimeJournal.js';
import {nodeEffectFileSystem, readEffectJournal} from '../../effect/index.js';
import {readJournalWindow} from '../../index/runtime/index.js';
import type {RuntimeEventReader} from '../../lane/coordinator/queue/index.js';
import {buildLaneFilePath} from '../../paths/index.js';

const COORDINATOR_JOURNAL = join('coordinator', 'journal', 'coordinator-events.jsonl');
const MAX_WINDOW_BYTES = 1024 * 1024;

/**
 * Pages the coordinator journal forward from its start. The offset of each page
 * is remembered from the previous one, so a caller must follow `nextSequence`,
 * which is how the bounded history projection reads.
 */
export function coordinatorEventReader(laneDir: string): RuntimeEventReader {
    const path = buildLaneFilePath(laneDir, COORDINATOR_JOURNAL);
    const offsets = new Map<number, number>([[0, 0]]);
    return Object.freeze({
        async readEvents(fromSequence: number, limit: number): Promise<DurableEventPage> {
            const window = readJournalWindow(path, {
                fromSequence, fromByteOffset: offsets.get(fromSequence) ?? 0, limit,
                maxBytes: MAX_WINDOW_BYTES, expected: null
            });
            const next = fromSequence + window.events.length;
            offsets.set(next, window.endByteOffset);
            const finished = window.exhausted || window.partialTail || window.events.length === 0;
            return {items: window.events, fromSequence, limit, nextSequence: finished ? null : next};
        }
    });
}

export function effectEventReader(laneDir: string): RuntimeEventReader {
    return Object.freeze({
        async readEvents(fromSequence: number, limit: number): Promise<DurableEventPage> {
            const {records, nextSequence} = readEffectJournal(laneDir, nodeEffectFileSystem);
            const items: readonly DurableEvent[] = records.slice(fromSequence, fromSequence + limit)
                .map((record) => ({...record}));
            const next = fromSequence + items.length;
            return {items, fromSequence, limit, nextSequence: next < nextSequence ? next : null};
        }
    });
}

/** Batches whose acceptance effect was verified; an attempted or uncertain one is not accepted. */
export function verifiedAcceptedTargets(laneDir: string): ReadonlySet<string> {
    return new Set(readEffectJournal(laneDir, nodeEffectFileSystem).records
        .filter(({payload}) => payload.effect === 'record-acceptance' && payload.phase === 'verified')
        .flatMap(({payload}) => [...payload.targetIds]));
}
