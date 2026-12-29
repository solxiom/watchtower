/**
 * The signal journal and its cursor on disk. The journal is the truth: a cursor
 * that is missing, unreadable, or behind it is derived again, and one that is
 * ahead of it proves that signals were lost.
 *
 * Every write needs `state/lane.lock`, which the callers hold.
 */
import {join} from 'node:path';
import {createWatchtowerError, type ErrorCode} from '../../../contracts/errors.js';
import {
    WORKER_AGENT_SIGNAL_CURSOR_PATH, WORKER_AGENT_SIGNAL_JOURNAL_PATH, parseWorkerAgentSignal, parseWorkerSignalCursor,
    type WorkerAgentSignalRecordV1, type WorkerSignalCursorV1
} from '../../../contracts/workerSignals.js';
import {nodeEffectFileSystem} from '../../effect/index.js';
import {canonicalJson, hasDuplicateJsonObjectKey} from '../../schemaComposition/index.js';
import {appendWorkerJournalLine, replaceWorkerStateFile, withWorkerJournalLock, type WorkerJournal} from '../workerEvents/index.js';

const MAX_JOURNAL_BYTES = 8 * 1024 * 1024;
const MAX_CURSOR_BYTES = 1024;

export function workerSignalError(code: ErrorCode, remediation: string) {
    return createWatchtowerError(code, {operation: 'record worker signal', target: WORKER_AGENT_SIGNAL_JOURNAL_PATH, remediation});
}

const JOURNAL: WorkerJournal = {path: WORKER_AGENT_SIGNAL_JOURNAL_PATH, error: workerSignalError};

export async function withSignalLock<T>(laneDir: string, run: () => T): Promise<T> {
    return await withWorkerJournalLock(laneDir, run, JOURNAL);
}

function readSignals(laneDir: string): readonly WorkerAgentSignalRecordV1[] {
    const read = nodeEffectFileSystem.readText(join(laneDir, WORKER_AGENT_SIGNAL_JOURNAL_PATH), MAX_JOURNAL_BYTES);
    if (read.kind === 'missing') return [];
    if (read.kind !== 'text' || (read.text !== '' && !read.text.endsWith('\n'))) return corrupt();
    const records = read.text.split('\n').slice(0, -1).map(parseLine);
    const ids = new Set(records.map(({signalId}) => signalId));
    if (ids.size !== records.length || records.some(({sequence}, index) => sequence !== index)) return corrupt();
    return records;
}

/**
 * Refuses a journal shorter than its cursor proves. It needs no lock, but it
 * does need this order: an emitter writes the journal first, so a cursor read before the
 * journal can never be ahead of a healthy one.
 */
export function readSettledSignals(laneDir: string): readonly WorkerAgentSignalRecordV1[] {
    const read = nodeEffectFileSystem.readText(join(laneDir, WORKER_AGENT_SIGNAL_CURSOR_PATH), MAX_CURSOR_BYTES);
    const cursor = read.kind === 'text' ? parseWorkerSignalCursor(read.text) : null;
    const records = readSignals(laneDir);
    return cursor !== null && cursor.nextSequence > records.length ? corrupt() : records;
}

export function appendSignal(laneDir: string, history: readonly WorkerAgentSignalRecordV1[], record: WorkerAgentSignalRecordV1): void {
    const line = lineOf(record);
    if (Buffer.byteLength([...history.map(lineOf), line].join('')) > MAX_JOURNAL_BYTES) {
        throw workerSignalError('ERR_INTEGRITY_FAILURE', 'The signal journal is full. Move it and its cursor aside while no watcher runs.');
    }
    appendWorkerJournalLine(laneDir, line.trimEnd(), JOURNAL);
    writeCursor(laneDir, [...history, record]);
}

export function replaceSignals(laneDir: string, records: readonly WorkerAgentSignalRecordV1[]): void {
    replaceWorkerStateFile(laneDir, records.map(lineOf).join(''), JOURNAL);
    writeCursor(laneDir, records);
}

function writeCursor(laneDir: string, records: readonly WorkerAgentSignalRecordV1[]): void {
    const pending = records.findIndex(({status}) => status === 'pending');
    const cursor: WorkerSignalCursorV1 = {
        schemaVersion: 1, nextSequence: records.length, lastDrainedSequence: (pending === -1 ? records.length : pending) - 1
    };
    replaceWorkerStateFile(laneDir, `${JSON.stringify(cursor)}\n`, {path: WORKER_AGENT_SIGNAL_CURSOR_PATH, error: workerSignalError});
}

function lineOf(record: WorkerAgentSignalRecordV1): string {
    return `${canonicalJson({...record})}\n`;
}

function parseLine(line: string): WorkerAgentSignalRecordV1 {
    let value: unknown;
    try { value = JSON.parse(line); } catch { return corrupt(); }
    return (hasDuplicateJsonObjectKey(line) ? null : parseWorkerAgentSignal(value)) ?? corrupt();
}

function corrupt(): never {
    throw workerSignalError('ERR_INTEGRITY_FAILURE', 'The signal journal is damaged; inspect it and its cursor before retrying.');
}
