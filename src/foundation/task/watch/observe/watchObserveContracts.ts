/**
 * Closed vocabulary and line grammar for the advisory lane observer
 * (`docs/spec/v1.md` §11.4, "Lane observation (non-authoritative)").
 *
 * An observation is a remark for an operator. No cursor, queue, authorization,
 * or journal depends on one. Nothing in this module performs I/O.
 */

import {ADVANCE_CODES, type AdvanceReport} from '../advance/laneAdvanceContracts.js';
import type {WorkerSignalReason, WorkerSignalRole} from '../../../../contracts/workerSignals.js';

export const WATCH_OBSERVE_PREFIX = 'WATCH_OBSERVE';
export const WATCH_OBSERVE_JOURNAL_PATH = 'reports/watch-observe.jsonl';

export const OBSERVE_RULE_CODES = [
    'ROUTE_MODEL_PLACEHOLDER',
    'ROUTE_MODEL_MISSING',
    'ROUTE_DOCUMENT_INVALID',
    'SESSION_ABSENT',
    'PANE_UNSUPPORTED_MODEL',
    'PANE_IDLE_AFTER_DISPATCH',
    'OBSERVE_CAPTURE_FAILED',
    // A batch or its watcher is stuck, whatever a worker already recorded.
    'LIFECYCLE_BLOCKED_STALE',
    'LIFECYCLE_HANDOFF_NO_REVIEWER',
    'LIFECYCLE_DISPATCH_ZOMBIE',
    'LIFECYCLE_WATCHER_STALE',
    // What an agent said when it stopped.
    'SIGNAL_WORKER_BLOCKED',
    'SIGNAL_WORKER_QUESTION',
    'SIGNAL_WORKER_OTHER',
    'SIGNAL_OUTCOME_UNRECORDED',
    // What lane auto-advance reported about the next batch or a publication.
    ...ADVANCE_CODES,
    // What the observer could not do. None of these describes the worker.
    'OBSERVE_CONFIG_INVALID',
    'OBSERVE_IN_FLIGHT_UNKNOWN',
    'OBSERVE_MODEL_UNAVAILABLE',
    'OBSERVE_JOURNAL_FAILED',
    'OBSERVE_AGENT_UNAVAILABLE',
    'OBSERVE_AGENT_BACKLOG',
    'OBSERVE_AGENT_MISMATCH',
    'OBSERVE_AGENT_UNCONFIRMED',
    'OBSERVE_OUTBOX_REBUILT',
    'OBSERVE_SIGNALS_UNAVAILABLE',
    'OBSERVE_REMINDERS_UNSAVED',
    'OBSERVE_FAILED'
] as const;

export type ObserveRuleCode = typeof OBSERVE_RULE_CODES[number];
/** Codes a model may add; they appear only on `layer: "model"` records. */
export type ObserveModelCode = `MODEL_${string}`;
export type ObserveCode = ObserveRuleCode | ObserveModelCode;

export type ObserveVerdict = 'ok' | 'attention' | 'unknown';
export type ObserveTrigger = 'attach' | 'post-dispatch' | 'heartbeat' | 'worker-signal' | 'advance';

export interface ObservedRoute {
    readonly model: string;
    readonly effort: string | null;
}

/** What identifies the pane text without carrying it. */
export interface PaneEvidenceRef {
    readonly sha256: string;
    readonly lines: number;
    /** The last non-empty line, redacted and bounded. */
    readonly lastLine: string;
}

/** The judgement of one layer, before it is stamped as a record. */
export interface ObserveFinding {
    readonly verdict: ObserveVerdict;
    readonly codes: readonly ObserveCode[];
    readonly summary: string;
    readonly recommendedOperatorSteps: readonly string[];
}

/** The worker agent signal a `worker-signal` observation answers. */
export interface ObservedSignal {
    readonly signalId: string;
    readonly sequence: number;
    readonly emittedAt: string;
    readonly role: WorkerSignalRole;
    readonly reason: WorkerSignalReason;
}

export interface WatchObservation extends ObserveFinding {
    readonly schemaVersion: 1;
    readonly observationId: string;
    readonly laneId: string;
    readonly at: string;
    readonly trigger: ObserveTrigger;
    readonly batchId: string | null;
    readonly session: string | null;
    /** The launch whose session was looked at, when the watcher made that launch. */
    readonly dispatchEdgeId: string | null;
    readonly route: ObservedRoute | null;
    readonly layer: 'rules' | 'model';
    /** Absent unless a signal caused the look. */
    readonly workerSignal?: ObservedSignal;
    readonly evidenceRefs: {readonly pane: PaneEvidenceRef | null};
}

/** The additive `observe` member of `WATCH_TICK`: the most recent observation when the tick was built. */
export interface WatchObservePointer {
    readonly observationId: string;
    readonly verdict: ObserveVerdict;
}

/** The facts of a mechanical pass the observer may see. It receives a copy and returns no decision. */
export interface ObservedPass {
    /** When the pass began. */
    readonly at: string;
    /** `null` when the ready set could not be computed. */
    readonly inFlight: readonly string[] | null;
    /** The batch this pass launched, if it launched one. */
    readonly launched: string | null;
    /** What the review-launch stage reported for each handoff it considered. */
    readonly reviews: readonly {readonly batchId: string; readonly status: string; readonly reason: string | null}[];
    /** What the lane auto-advance stage reported, `null` when it had nothing to say. */
    readonly advance?: AdvanceReport | null;
}

/** The port the mechanical cycle notifies. It must return at once and must not throw. */
export interface WatchPassObserver {
    afterPass(pass: ObservedPass): WatchObservePointer | null;
    /** Handoffs whose review launch the lane's settings allow the review-launch stage to try again. */
    reviewRetries?(): ReadonlySet<string>;
    /** The observer agent's tmux session, `null` when the lane keeps none. */
    agentSession?(): string | null;
}

export function renderWatchObservation(observation: WatchObservation): string {
    return `${WATCH_OBSERVE_PREFIX} ${JSON.stringify(observation)}`;
}

/** Control characters become spaces, so untrusted text stays one inert line. */
export function boundedLine(value: string, maximum: number): string {
    return value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, maximum);
}
