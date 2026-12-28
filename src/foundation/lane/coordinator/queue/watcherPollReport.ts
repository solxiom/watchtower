/**
 * Per-candidate disposition and report assembly for one watcher poll (CA-13).
 *
 * Split out of `WatcherPoller` so that owner sequences §14 steps 1–5 and 10 and
 * nothing else. Two things live here, both pure: what one candidate's outcome
 * *was*, and how a window of those outcomes becomes the closed
 * `WatcherPollReport`.
 *
 * `settled` is the load-bearing field. It answers one question — may its stream's
 * cursor position move past this event? — and it is deliberately not the same
 * as "nothing went wrong": an enqueued trigger is a perfectly good outcome that
 * still leaves outstanding work behind it.
 */
import type {
    JournalStream, JournalStreamPosition, TriggerCandidate, WatcherPollReport, WatcherStreamProgress
} from '../../../../contracts/coordinatorReplay.js';

/** One candidate's outcome, and whether it leaves the cursor free to move past it. */
export interface Disposition {
    readonly settled: boolean;
    readonly enqueuedTriggerId?: string;
    readonly duplicateEventId?: string;
    readonly m0EventId?: string;
    readonly m0Unhandled?: boolean;
    readonly holdApplied?: string;
    readonly invalidatedTriggerIds?: readonly string[];
}

export interface PollReportInput {
    readonly coordinator: WatcherStreamProgress;
    readonly worker: WatcherStreamProgress;
    readonly dispositions: readonly Disposition[];
}

/** One stream's share of a merged page, still in that stream's journal order. */
export interface StreamRun {
    readonly candidates: readonly TriggerCandidate[];
    readonly dispositions: readonly Disposition[];
}

export function streamRunOf(
    stream: JournalStream, candidates: readonly TriggerCandidate[], dispositions: readonly Disposition[]
): StreamRun {
    const own = (candidate: TriggerCandidate) => (candidate.stream ?? 'coordinator') === stream;
    return {candidates: candidates.filter(own), dispositions: dispositions.filter((_item, index) => own(candidates[index]))};
}

/** What the poll covered in one stream, measured from the position it started at. */
export function streamProgress(
    start: JournalStreamPosition, {candidates}: StreamRun, cursorAdvancedTo: string | null
): WatcherStreamProgress {
    return Object.freeze({
        fromSequence: start.lastProcessedSequence + 1, scanned: candidates.length,
        highWaterSequence: candidates.at(-1)?.sequence ?? start.lastProcessedSequence, cursorAdvancedTo
    });
}

/**
 * The longest leading run of settled candidates within one stream. A gap is fatal
 * to the whole remainder on purpose: a stream has a single position, so checkpointing past
 * an unhandled event would declare it handled.
 */
export function settledPrefix({candidates, dispositions}: StreamRun): readonly TriggerCandidate[] {
    const stop = dispositions.findIndex((disposition) => !disposition.settled);
    return stop === -1 ? candidates : candidates.slice(0, stop);
}

export function pollReport(input: PollReportInput): WatcherPollReport {
    const {coordinator, worker, dispositions} = input;
    const scanned = coordinator.scanned + worker.scanned;
    return Object.freeze({
        ok: scanned > 0, reason: scanned > 0 ? null : 'WATCHER_NO_EVENTS' as const, ...coordinator, scanned, worker,
        enqueuedTriggerIds: collect(dispositions, (item) => item.enqueuedTriggerId),
        m0EventIds: collect(dispositions, (item) => item.m0EventId),
        m0UnhandledEventIds: collect(dispositions, (item) => item.m0Unhandled === true ? item.m0EventId : undefined),
        duplicateEventIds: collect(dispositions, (item) => item.duplicateEventId),
        holdsApplied: collect(dispositions, (item) => item.holdApplied),
        invalidatedTriggerIds: Object.freeze(dispositions.flatMap((item) => [...item.invalidatedTriggerIds ?? []]))
    });
}

function collect(dispositions: readonly Disposition[], pick: (item: Disposition) => string | undefined): readonly string[] {
    return Object.freeze(dispositions.map(pick).filter((value): value is string => value !== undefined));
}
