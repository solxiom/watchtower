/**
 * Closed vocabulary and line grammar for the foreground watcher's mechanical
 * tick (`docs/spec/v1.md` §11.4, `docs/spec/coordinator-automation.md` §14).
 *
 * Every line is one self-contained `PREFIX {json}` record, matching the
 * heartbeat line's shape. Nothing here performs I/O or decides anything.
 */
import type {WatcherPollReport} from '../../../contracts/coordinatorReplay.js';
import type {ReadySetClassification} from '../../../contracts/scheduling.js';
import type {WatchAcceptReport} from './accept/watchAcceptContracts.js';
import type {AdvanceReport} from './advance/laneAdvanceContracts.js';
import type {WatchDispatchReport} from './dispatch/watchDispatchContracts.js';
import type {WatchObservePointer} from './observe/watchObserveContracts.js';
import type {WatchReviewLaunchReport} from './review/watchReviewContracts.js';

export const WATCH_TICK_PREFIX = 'WATCH_TICK';
export const WATCH_TICK_ERROR_PREFIX = 'WATCH_TICK_ERROR';
const MAX_ERROR_MESSAGE = 200;

/** A unique ready batch waits because its dispatch was refused, failed, or is uncertain. */
export const WATCHER_DISPATCH_DEFERRED = 'WATCHER_DISPATCH_DEFERRED';
/** An `accept` holds its cursor because it was refused or its publication will be retried. */
export const WATCHER_ACCEPT_DEFERRED = 'WATCHER_ACCEPT_DEFERRED';

/**
 * Ready-set gates (`coordinator-automation.md` §5.3) the projection does not
 * evaluate. Reported on every projection so `unique` is never mistaken for
 * permission to dispatch; the dispatcher checks each one before it launches (§14.1).
 */
export const UNEVALUATED_READY_GATES = Object.freeze([
    'baseline-drift', 'resource-claims', 'endpoint-route', 'reserved-capacity'
] as const);

export interface WatchReadySummary {
    readonly classification: ReadySetClassification;
    readonly pending: number;
    readonly candidateBatchIds: readonly string[];
    /** Pending batches whose launch was verified; none of them is a candidate. */
    readonly inFlight: readonly string[];
    readonly unevaluated: readonly string[];
}

export type WatchTickStage = 'poll' | 'review-launch' | 'ready-set' | 'dispatch';

export interface WatchTickFailure {
    readonly stage: WatchTickStage;
    readonly reason: string;
    readonly message: string;
}

export interface WatchTickReport {
    readonly at: string;
    readonly poll: WatcherPollReport | null;
    /** One entry per `accept` the poll reached, present even when the poll then failed. */
    readonly accepts: readonly WatchAcceptReport[];
    readonly ready: WatchReadySummary | null;
    /** `null` when the ready set named no unique batch or the dispatch stage failed. */
    readonly dispatch: WatchDispatchReport | null;
    readonly deferred: readonly string[];
    readonly failures: readonly WatchTickFailure[];
    /** What lane auto-advance did, absent when it is off and no publication is stuck. */
    readonly advance?: AdvanceReport;
    /** The latest advisory observation, absent when there is none. It explains nothing about this pass. */
    readonly observe?: WatchObservePointer;
    /** The observer agent's tmux session, absent when the lane keeps none. */
    readonly observerSession?: string;
    /** Mechanical reviewer tmux launches attempted after poll on implementer handoff. */
    readonly reviewLaunches?: readonly WatchReviewLaunchReport[];
}

/** One bounded mechanical pass. `cancellation` aborts the packaged task on shutdown. */
export interface WatchMechanicalCycle {
    run(cancellation: AbortSignal): Promise<WatchTickReport>;
}

/** Renders one tick: at most one summary line, then one line per failed stage. */
export function renderWatchTick(tick: number, report: WatchTickReport): readonly string[] {
    const lines = report.failures.map((failure) => renderWatchTickError(tick, report.at, failure));
    if (report.poll === null && report.ready === null && report.accepts.length === 0) return lines;
    return [`${WATCH_TICK_PREFIX} ${JSON.stringify({
        at: report.at, tick, poll: pollFields(report.poll), accepts: report.accepts, readySet: report.ready, dispatch: report.dispatch,
        deferred: report.deferred, advance: report.advance, observe: report.observe, observerSession: report.observerSession,
        reviewLaunches: report.reviewLaunches
    })}`, ...lines];
}

export function renderWatchTickError(tick: number, at: string, failure: WatchTickFailure): string {
    return `${WATCH_TICK_ERROR_PREFIX} ${JSON.stringify({at, tick, ...failure})}`;
}

/** Narrows any thrown value to a bounded single-line failure; a stack never reaches the sink. */
export function watchTickFailure(stage: WatchTickStage, error: unknown): WatchTickFailure {
    const message = error instanceof Error ? error.message : String(error);
    return {stage, reason: reasonOf(error), message: message.replace(/\s+/gu, ' ').slice(0, MAX_ERROR_MESSAGE)};
}

function reasonOf(error: unknown): string {
    if (typeof error !== 'object' || error === null) return 'ERR_INTERNAL';
    const {reason, code} = error as {readonly reason?: unknown; readonly code?: unknown};
    if (typeof reason === 'string') return reason;
    return typeof code === 'string' ? code : 'ERR_INTERNAL';
}

function pollFields(poll: WatcherPollReport | null) {
    if (poll === null) return null;
    return {
        outcome: poll.reason === 'WATCHER_NO_EVENTS' ? 'no-work' : 'ingested',
        fromSequence: poll.fromSequence, scanned: poll.scanned, enqueued: poll.enqueuedTriggerIds.length,
        duplicates: poll.duplicateEventIds.length, observed: poll.m0EventIds.length - poll.m0UnhandledEventIds.length,
        held: poll.m0UnhandledEventIds.length, cursorAdvancedTo: poll.cursorAdvancedTo, worker: poll.worker
    };
}
