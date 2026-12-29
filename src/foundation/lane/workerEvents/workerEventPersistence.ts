import {constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync, writeSync} from 'node:fs';
import {join} from 'node:path';
import {cmd} from '@nirvana/base/terminal';
import {WORKER_EVENT_JOURNAL_PATH} from '../../../contracts/events.js';
import type {ErrorCode, WatchtowerError} from '../../../contracts/errors.js';
import {acquireWriteLock} from '../../storage/sqliteWriteLock.js';
import {workerEventError} from './workerEventInput.js';

/** One worker-written file under the lane's `state/`, and how a refusal about it is named. */
export interface WorkerJournal {
    readonly path: string;
    readonly error: (code: ErrorCode, remediation: string) => WatchtowerError;
}

const EVENTS: WorkerJournal = {path: WORKER_EVENT_JOURNAL_PATH, error: workerEventError};

/** A flock on an inherited descriptor remains held by the parent's open file description. */
export async function withWorkerJournalLock<T>(laneDir: string, run: () => T, journal: WorkerJournal = EVENTS): Promise<T> {
    const state = join(laneDir, 'state');
    safePath(journal, laneDir, true);
    try {
        mkdirSync(state, {mode: 0o755});
        syncDirectory(laneDir);
    } catch (error) {
        if (!missingOrExists(error, 'EEXIST')) throw error;
    }
    safePath(journal, state, true);
    const lock = join(state, 'lane.lock');
    safePath(journal, lock, false, true);
    // The existing init/upgrade owners use a durable exclusive lock record on
    // this same path. Retain that protocol as well as the specified flock.
    const lease = await acquireWriteLock(lock);
    try {
        return withFlock(journal, lock, laneDir, run);
    } finally { await lease.release(); }
}

function withFlock<T>(journal: WorkerJournal, lock: string, laneDir: string, run: () => T): T {
    const fd = safeOpen(journal, lock, constants.O_RDWR);
    try {
        try {
            cmd.execSync({command: 'flock', args: ['-w', '5', '3'], options: {stdio: ['ignore', 'ignore', 'ignore', fd]}});
        } catch {
            throw journal.error('ERR_LOCK_CONFLICT', 'Wait for the lane lock to become available and retry.');
        }
        safePath(journal, join(laneDir, journal.path), false, true);
        return run();
    } finally { closeSync(fd); }
}

export function appendWorkerJournalLine(laneDir: string, line: string, journal: WorkerJournal = EVENTS): void {
    const fd = safeOpen(journal, join(laneDir, journal.path), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT);
    try {
        const bytes = Buffer.from(`${line}\n`, 'utf8');
        if (writeSync(fd, bytes) !== bytes.length) throw new Error('incomplete write');
        fsyncSync(fd);
        syncDirectory(join(laneDir, 'state'));
    } catch {
        throw journal.error('ERR_INTEGRITY_FAILURE', 'Inspect the worker journal before retrying an append whose durability is uncertain.');
    } finally { closeSync(fd); }
}

/** Replaces the whole file durably. A reader without the lock sees the old or the new text, never a part. */
export function replaceWorkerStateFile(laneDir: string, text: string, journal: WorkerJournal): void {
    const path = join(laneDir, journal.path);
    const staged = `${path}.tmp`;
    safePath(journal, path, false, true);
    // Only the lock holder writes here, so a staged file is left over from a crash.
    rmSync(staged, {force: true});
    const fd = safeOpen(journal, staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    try {
        const bytes = Buffer.from(text, 'utf8');
        for (let written = 0; written < bytes.length;) written += writeSync(fd, bytes, written);
        fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(staged, path);
    syncDirectory(join(laneDir, 'state'));
}

function syncDirectory(path: string): void {
    const directory = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { fsyncSync(directory); } finally { closeSync(directory); }
}

function safeOpen(journal: WorkerJournal, path: string, flags: number): number {
    safePath(journal, path, false, true);
    const fd = openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o002) !== 0 || stat.uid !== process.getuid?.()) {
        closeSync(fd);
        unsafe(journal);
    }
    return fd;
}

function safePath(journal: WorkerJournal, path: string, directory: boolean, absent = false): void {
    try {
        const stat = lstatSync(path);
        if (realpathSync(path) !== path || (stat.mode & 0o002) !== 0 || stat.uid !== process.getuid?.()
            || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) unsafe(journal);
    } catch (error) {
        if (absent && missingOrExists(error, 'ENOENT')) return;
        throw error;
    }
}

function missingOrExists(error: unknown, code: string): boolean {
    return error instanceof Error && Reflect.get(error, 'code') === code;
}

function unsafe(journal: WorkerJournal): never {
    throw journal.error('ERR_PATH_ESCAPE', 'Restore ordinary, owner-controlled lane state paths without links or world write access.');
}
