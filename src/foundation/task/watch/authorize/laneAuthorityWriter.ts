/**
 * Durable replacement of the two lane files that grant launch authority.
 *
 * The watcher trusts them by owner and mode, so this adapter refuses a location
 * another account controls and publishes complete bytes only: staged beside the
 * target, synced, then renamed. The staged-write primitives are CA-10's; Node's
 * `lstat` and `chmod` are used directly because the Nirvana storage facade
 * exposes neither ownership nor an exact mode (`NIRVANA_API_GAP`).
 */
import {randomUUID} from 'node:crypto';
import {chmodSync, lstatSync, mkdirSync, type Stats} from 'node:fs';
import {dirname, join} from 'node:path';
import {nodeEffectFileSystem} from '../../../effect/index.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';

const FILE_MODE = 0o644;
const DIRECTORY_MODE = 0o755;
const OTHER_WRITABLE = 0o002;

/** Writes nothing; also run by a dry run, so it reports the refusal an apply would meet. */
export function assertAuthorityPath(laneDir: string, relativePath: string): void {
    const path = join(laneDir, relativePath);
    const coordinator = join(laneDir, 'coordinator');
    for (const directory of new Set([laneDir, coordinator, dirname(path)])) {
        const stat = inspect(directory);
        // Only the file's own directory may be created; the lane itself must exist.
        if (stat === null && directory !== laneDir && directory !== coordinator) continue;
        if (stat === null || !stat.isDirectory()) throw unsafe(directory, 'is not a directory');
        assertPrivate(directory, stat);
    }
    const file = inspect(path);
    if (file === null) return;
    if (!file.isFile()) throw unsafe(path, 'is not a regular file');
    assertPrivate(path, file);
}

export function writeAuthorityFile(laneDir: string, relativePath: string, content: string): void {
    assertAuthorityPath(laneDir, relativePath);
    const path = join(laneDir, relativePath);
    const directory = dirname(path);
    if (inspect(directory) === null) {
        mkdirSync(directory);
        chmodSync(directory, DIRECTORY_MODE);
        nodeEffectFileSystem.syncDirectory(dirname(directory));
    }
    const staged = `${path}.staging-${randomUUID()}`;
    try {
        nodeEffectFileSystem.createExclusive(staged, content, FILE_MODE);
        // The creation mode is subject to the umask; the watcher's rule is about the final one.
        chmodSync(staged, FILE_MODE);
        nodeEffectFileSystem.renameOver(staged, path);
    } catch (error) {
        nodeEffectFileSystem.remove(staged);
        throw error;
    }
    nodeEffectFileSystem.syncDirectory(directory);
}

function assertPrivate(path: string, stat: Stats): void {
    if (stat.uid !== process.geteuid?.()) throw unsafe(path, 'belongs to another account, so the watcher would not trust the file');
    if ((stat.mode & OTHER_WRITABLE) !== 0) throw unsafe(path, 'is writable by other users');
}

function inspect(path: string): Stats | null {
    return lstatSync(path, {throwIfNoEntry: false}) ?? null;
}

function unsafe(path: string, problem: string): WatchDispatchRefusal {
    return new WatchDispatchRefusal('DISPATCH_AUTHORIZE_PATH_UNSAFE', `${path} ${problem}.`);
}
