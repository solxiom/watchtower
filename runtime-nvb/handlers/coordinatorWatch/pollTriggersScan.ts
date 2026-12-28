/**
 * The bounded journal scan behind `wt:coordinator:poll-triggers` (CA-13
 * correction-01 F4, correction-03 F4).
 *
 * The JSONL parse is **not** reimplemented here: `readJournalWindow` is CA-03's
 * accepted reader, compiled into the packaged runtime rather than copied, so
 * "what is a durable event and is this journal intact?" keeps one answer in the
 * product and in the package.
 *
 * The scan is bounded in *bytes, records, and memory* — not merely truncated
 * after the fact. It opens the journal at the cursor's byte offset, reads at
 * most `MAX_POLL_BYTES` from there in fixed chunks, and stops at `limit`
 * records. Nothing before the offset is read, so poll cost is a function of the
 * page size and never of journal length. There is no full-history fallback: an
 * offset that does not land on the claimed sequence is one typed refusal,
 * because rescanning from zero would answer a corruption signal with an
 * unbounded read and a re-delivery of every historical event.
 *
 * The value it adds over the in-process SQLite path is the §9 checkpoint data
 * the index cannot expose: per-record byte offsets and the boundary checkpoint,
 * which is what lets a watcher poll write a complete cursor.
 *
 * The cursor's checkpoint is *carried in and validated*, never invented here
 * (correction-04 F4). The task reports no journal identity of its own: a bounded
 * reader cannot compute one for the whole file, and correction-03's fixed
 * first-4096-byte hash was worse than none — it read byte zero on every poll and
 * still could not see a valid record replacement after byte 4096.
 *
 * The coordinator and worker journals are read the same way, each from its own
 * position and under its own limits, then merged. Merging repeatedly takes the
 * earlier `at` of the two stream heads, coordinator first on a tie or an
 * unreadable timestamp, so a stream's own order never changes.
 */
import {readJournalWindow, type JournalWindow} from '../../foundation/index/runtime/journalWindowReader.js';
import {
    isContainedLaneDir, journalPathFor, refusedPoll, MAX_POLL_BYTES,
    type PollCandidate, type PollFailureCode, type PollStream, type PollStreamPosition, type PollStreamWindow,
    type PollTriggersInput, type PollTriggersResult
} from './coordinatorWatchTaskContracts.js';
import {escapesLane, isWorkerLifecycleEvent} from './workerJournalPolicy.js';

interface StreamPage {
    readonly window: PollStreamWindow;
    readonly candidates: readonly PollCandidate[];
}

/** A lane has no worker journal until its first worker event. */
const UNSTARTED: StreamPage = {
    window: {partialTail: false, endByteOffset: 0, journalByteLength: 0, readRanges: [], exhausted: true}, candidates: []
};

export function runPollTriggers(input: PollTriggersInput): PollTriggersResult {
    if (!isContainedLaneDir(input.laneDir)) return refusedPoll('COORDINATOR_POLL_PATH_ESCAPE');
    const coordinator = scanStream('coordinator', input, input);
    if (typeof coordinator === 'string') return refusedPoll(coordinator, 'coordinator');
    const worker = scanStream('worker', input, input.worker);
    if (typeof worker === 'string') return refusedPoll(worker, 'worker');
    return {
        schemaVersion: 2, ok: true, operation: 'poll-triggers', ...coordinator.window, worker: worker.window,
        candidates: mergeByTime(coordinator.candidates, worker.candidates)
    };
}

function scanStream(
    stream: PollStream, {laneDir, limit}: PollTriggersInput, position: PollStreamPosition
): StreamPage | PollFailureCode {
    const path = journalPathFor(laneDir, stream);
    let window: JournalWindow;
    try {
        if (escapesLane(laneDir, path)) return 'COORDINATOR_POLL_PATH_ESCAPE';
        window = readJournalWindow(path, {
            fromSequence: position.fromSequence, fromByteOffset: position.fromByteOffset,
            expected: position.expected, limit, maxBytes: MAX_POLL_BYTES
        });
    } catch (error) {
        const reason = reasonOf(error);
        if (stream === 'worker' && reason === 'JOURNAL_NOT_FOUND') {
            // Absent before the first event is normal; absent after one was consumed is a lost journal.
            return position.fromSequence === 0 && position.expected === null ? UNSTARTED : 'COORDINATOR_POLL_CURSOR_MISMATCH';
        }
        // A cursor that no longer matches the journal is reported apart from a
        // missing or corrupt one: the first needs an explicit runtime-index
        // rebuild decision, the second is an integrity incident. The handler
        // never repairs or truncates either.
        return reason === 'JOURNAL_CHECKPOINT_MISMATCH'
            ? 'COORDINATOR_POLL_CURSOR_MISMATCH' : 'COORDINATOR_POLL_JOURNAL_UNREADABLE';
    }
    if (stream === 'worker' && !window.events.every(isWorkerLifecycleEvent)) return 'COORDINATOR_POLL_WORKER_EVENT_INVALID';
    return {window: windowOf(window), candidates: candidatesOf(stream, window)};
}

function windowOf(window: JournalWindow): PollStreamWindow {
    return {
        partialTail: window.partialTail, endByteOffset: window.endByteOffset, journalByteLength: window.byteLength,
        readRanges: window.readRanges, exhausted: window.exhausted
    };
}

function candidatesOf(stream: PollStream, window: JournalWindow): readonly PollCandidate[] {
    return window.events.map((event, index) => ({
        stream, eventId: event.eventId, sequence: event.sequence, eventType: event.type, correlationId: event.correlationId,
        batchId: stream === 'worker' ? stringField(event.payload, 'batch') : stringField(event, 'batchId'), at: event.at,
        byteOffset: window.offsets[index] + window.lengths[index],
        recordDigest: window.recordDigests[index]
    }));
}

function mergeByTime(coordinator: readonly PollCandidate[], worker: readonly PollCandidate[]): readonly PollCandidate[] {
    const merged: PollCandidate[] = [];
    let next = 0;
    for (const event of coordinator) {
        while (next < worker.length && Date.parse(worker[next].at) < Date.parse(event.at)) merged.push(worker[next++]);
        merged.push(event);
    }
    return [...merged, ...worker.slice(next)];
}

function reasonOf(error: unknown): string | null {
    const reason = (error as {reason?: unknown} | null)?.reason;
    return typeof reason === 'string' ? reason : null;
}

function stringField(record: Readonly<Record<string, unknown>>, field: string): string | null {
    const value = record[field];
    return typeof value === 'string' && value !== '' ? value : null;
}
