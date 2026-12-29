/**
 * Closed contract of the worker agent signals (`docs/spec/v1.md` §11.4, "Worker
 * agent signals"): an agent says that it stopped, so the lane observer looks.
 *
 * A signal is not a worker lifecycle event. It accepts, dispatches, and releases
 * nothing. Nothing in this module performs I/O.
 */

export const WORKER_AGENT_SIGNAL_JOURNAL_PATH = 'state/worker-agent-signals.jsonl';
export const WORKER_AGENT_SIGNAL_CURSOR_PATH = 'state/worker-agent-signals.cursor.json';

export const WORKER_SIGNAL_ROLES = ['implementer', 'reviewer', 'coordinator-worker', 'other'] as const;
export type WorkerSignalRole = typeof WORKER_SIGNAL_ROLES[number];

export const WORKER_SIGNAL_REASONS = [
    'idle', 'blocked', 'question', 'outcome-ready', 'review-done', 'handoff-pending', 'other'
] as const;
export type WorkerSignalReason = typeof WORKER_SIGNAL_REASONS[number];

const STATUSES = ['pending', 'drained', 'superseded'] as const;
export type WorkerSignalStatus = typeof STATUSES[number];

export const MAX_SIGNAL_MESSAGE = 512;

/** What an agent may state. Everything else in a record is stamped by Watchtower. */
export interface WorkerSignalInput {
    readonly role: WorkerSignalRole;
    /** Absent only for the role `other`. */
    readonly batchId?: string;
    readonly session: string;
    readonly reason: WorkerSignalReason;
    /** Untrusted text of the agent. */
    readonly message?: string;
    readonly correlationId?: string;
}

export interface WorkerAgentSignalRecordV1 extends WorkerSignalInput {
    readonly schemaVersion: 1;
    readonly sequence: number;
    readonly signalId: string;
    readonly emittedAt: string;
    readonly status: WorkerSignalStatus;
    readonly drainedAt?: string;
    /** The `observationId` of the `WATCH_OBSERVE` record that answered this signal. */
    readonly observePassId?: string;
}

/** Derived from the journal: every signal up to `lastDrainedSequence` is settled; -1 means none is. */
export interface WorkerSignalCursorV1 {
    readonly schemaVersion: 1;
    readonly nextSequence: number;
    readonly lastDrainedSequence: number;
}

const BATCH = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
/** `.` and `:` are tmux target syntax. */
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;
const CONTROL = /[\p{Cc}\u2028\u2029]/u;
const INPUT_KEYS = ['role', 'batchId', 'session', 'reason', 'message', 'correlationId'];
const RECORD_KEYS = [...INPUT_KEYS, 'schemaVersion', 'sequence', 'signalId', 'emittedAt', 'status', 'drainedAt', 'observePassId'];

type Fields = Readonly<Record<string, unknown>>;

/** `null` for anything but the closed input. An absent member and `undefined` are the same. */
export function parseWorkerSignalInput(value: unknown): WorkerSignalInput | null {
    return isFields(value) && hasOnly(value, INPUT_KEYS) ? inputOf(value) : null;
}

/** `null` for anything but the closed record. */
export function parseWorkerAgentSignal(value: unknown): WorkerAgentSignalRecordV1 | null {
    if (!isFields(value) || !hasOnly(value, RECORD_KEYS) || value.schemaVersion !== 1) return null;
    const input = inputOf(value);
    const {sequence, signalId, emittedAt, drainedAt, observePassId} = value;
    const status = STATUSES.find((candidate) => candidate === value.status);
    if (input === null || status === undefined || !isCount(sequence) || !isUuid(signalId) || !isTime(emittedAt)) return null;
    const record = {schemaVersion: 1 as const, sequence, signalId, emittedAt, ...input, status};
    if (status === 'pending') return drainedAt === undefined && observePassId === undefined ? record : null;
    if (!isTime(drainedAt) || typeof observePassId !== 'string' || !BATCH.test(observePassId)) return null;
    return {...record, drainedAt, observePassId};
}

/** `null` for a cursor that must be rebuilt from the journal. */
export function parseWorkerSignalCursor(text: string): WorkerSignalCursorV1 | null {
    let value: unknown;
    try { value = JSON.parse(text); } catch { return null; }
    if (!isFields(value) || value.schemaVersion !== 1) return null;
    const {nextSequence, lastDrainedSequence} = value;
    if (!isCount(nextSequence) || !Number.isSafeInteger(lastDrainedSequence)) return null;
    const last = lastDrainedSequence as number;
    return last >= -1 && last < nextSequence ? {schemaVersion: 1, nextSequence, lastDrainedSequence: last} : null;
}

function inputOf({batchId, session, message, correlationId, ...value}: Fields): WorkerSignalInput | null {
    const role = WORKER_SIGNAL_ROLES.find((candidate) => candidate === value.role);
    const reason = WORKER_SIGNAL_REASONS.find((candidate) => candidate === value.reason);
    if (role === undefined || reason === undefined || typeof session !== 'string' || !SESSION.test(session)) return null;
    if (batchId === undefined ? role !== 'other' : typeof batchId !== 'string' || !BATCH.test(batchId)) return null;
    if (message === undefined ? reason === 'other' : !isMessage(message)) return null;
    if (correlationId !== undefined && !isUuid(correlationId)) return null;
    return {
        role, session, reason, ...typeof batchId === 'string' ? {batchId} : {},
        ...typeof message === 'string' ? {message} : {}, ...correlationId === undefined ? {} : {correlationId}
    };
}

function isMessage(value: unknown): value is string {
    return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_SIGNAL_MESSAGE && !CONTROL.test(value);
}

function isFields(value: unknown): value is Fields {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnly(value: Fields, keys: readonly string[]): boolean {
    return Object.keys(value).every((key) => keys.includes(key));
}

function isCount(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isUuid(value: unknown): value is string {
    return typeof value === 'string' && UUID.test(value);
}

function isTime(value: unknown): value is string {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/u.test(value) && !Number.isNaN(Date.parse(value));
}
