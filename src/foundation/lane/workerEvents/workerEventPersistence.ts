import {constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, writeSync} from 'node:fs';
import {join} from 'node:path';
import {cmd} from '@nirvana/base/terminal';
import {WORKER_EVENT_JOURNAL_PATH} from '../../../contracts/events.js';
import {acquireWriteLock} from '../../storage/sqliteWriteLock.js';
import {workerEventError} from './workerEventInput.js';

/** A flock on an inherited descriptor remains held by the parent's open file description. */
export async function withWorkerJournalLock<T>(laneDir: string, run: () => T): Promise<T> {
    const state = join(laneDir, 'state');
    safePath(laneDir, true);
    try {
        mkdirSync(state, {mode: 0o755});
        syncDirectory(laneDir);
    } catch (error) {
        if (!missingOrExists(error, 'EEXIST')) throw error;
    }
    safePath(state, true);
    const lock = join(state, 'lane.lock');
    safePath(lock, false, true);
    // The existing init/upgrade owners use a durable exclusive lock record on
    // this same path. Retain that protocol as well as the specified flock.
    const lease = await acquireWriteLock(lock);
    try {
        return withFlock(lock, laneDir, run);
    } finally { await lease.release(); }
}

function withFlock<T>(lock: string, laneDir: string, run: () => T): T {
    const fd = safeOpen(lock, constants.O_RDWR);
    try {
        try {
            cmd.execSync({command: 'flock', args: ['-w', '5', '3'], options: {stdio: ['ignore', 'ignore', 'ignore', fd]}});
        } catch {
            throw workerEventError('ERR_LOCK_CONFLICT', 'Wait for the lane lock to become available and retry.');
        }
        safePath(join(laneDir, WORKER_EVENT_JOURNAL_PATH), false, true);
        return run();
    } finally { closeSync(fd); }
}

export function appendWorkerJournalLine(laneDir: string, line: string): void {
    const path = join(laneDir, WORKER_EVENT_JOURNAL_PATH);
    const fd = safeOpen(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT);
    try {
        const bytes = Buffer.from(`${line}\n`, 'utf8');
        if (writeSync(fd, bytes) !== bytes.length) throw new Error('incomplete write');
        fsyncSync(fd);
        syncDirectory(join(laneDir, 'state'));
    } catch {
        throw workerEventError('ERR_INTEGRITY_FAILURE', 'Inspect the worker journal before retrying an append whose durability is uncertain.');
    } finally { closeSync(fd); }
}

function syncDirectory(path: string): void {
    const directory = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { fsyncSync(directory); } finally { closeSync(directory); }
}

function safeOpen(path: string, flags: number): number {
    safePath(path, false, true);
    const fd = openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o002) !== 0 || stat.uid !== process.getuid?.()) {
        closeSync(fd);
        unsafe();
    }
    return fd;
}

function safePath(path: string, directory: boolean, absent = false): void {
    try {
        const stat = lstatSync(path);
        if (realpathSync(path) !== path || (stat.mode & 0o002) !== 0 || stat.uid !== process.getuid?.()
            || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) unsafe();
    } catch (error) {
        if (absent && missingOrExists(error, 'ENOENT')) return;
        throw error;
    }
}

function missingOrExists(error: unknown, code: string): boolean {
    return error instanceof Error && Reflect.get(error, 'code') === code;
}

function unsafe(): never {
    throw workerEventError('ERR_PATH_ESCAPE', 'Restore ordinary, owner-controlled lane state paths without links or world write access.');
}
