/**
 * Reads a lane file that grants launch authority.
 *
 * The lane capsule and the worker routes decide that a paid agent starts and
 * under which account, so their bytes are trusted only from a regular file that
 * belongs to the account running the watcher and that other users cannot write.
 * Either the lane directory lets nobody else in, as in a lane shared through ACLs
 * whose mask is closed, and the file has no second name outside it; or neither the
 * file nor any directory from the lane down to it is writable for a group or for
 * everyone. Group bits are also the mask of an ACL.
 */
import {closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, type Stats} from 'node:fs';
import {dirname, relative, resolve, sep} from 'node:path';
import {buildLaneFilePath} from '../../../paths/index.js';

const MAX_BYTES = 1024 * 1024;
const WRITABLE_BY_OTHERS = 0o022;
const OPEN_TO_OTHERS = 0o077;

/** `null` when absent; throws when the file exists but cannot be trusted. */
export function readOwnedLaneFile(laneDir: string, relativePath: string): string | null {
    const path = buildLaneFilePath(laneDir, relativePath);
    let descriptor: number;
    try {
        // Without O_NONBLOCK, opening a FIFO would hold the watcher until somebody writes to it.
        descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
    try {
        const stat = fstatSync(descriptor);
        if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error(`${relativePath} is not a bounded regular file.`);
        if (stat.uid !== process.geteuid?.() || !onlyOwnerWrites(stat, directoriesTo(laneDir, path))) {
            throw new Error(`${relativePath} must belong to the watcher's account and must not be writable by other users, also not through a hard link. Close the lane directory (chmod 700) or take group write access from the file and the directories above it (chmod g-w).`);
        }
        return readFileSync(descriptor, 'utf8');
    } finally {
        closeSync(descriptor);
    }
}

/** Whoever may write one of the directories can put another file of the same owner in place. */
function onlyOwnerWrites(file: Stats, directories: readonly Stats[]): boolean {
    const owned = directories.every((directory) => directory.isDirectory() && directory.uid === process.geteuid?.());
    const unwritable = [file, ...directories].every(({mode}) => (mode & WRITABLE_BY_OTHERS) === 0);
    const closed = (directories[0].mode & OPEN_TO_OTHERS) === 0;
    return owned && (unwritable || (closed && (file.nlink === 1 || (file.mode & WRITABLE_BY_OTHERS) === 0)));
}

/** The lane directory first. `lstat` shows a symbolic link as what it is, so none of them can lead out of the lane. */
function directoriesTo(laneDir: string, path: string): readonly Stats[] {
    const root = resolve(laneDir);
    const names = relative(root, dirname(path)).split(sep).filter((name) => name !== '');
    return [root, ...names.map((_, index) => resolve(root, ...names.slice(0, index + 1)))].map((directory) => lstatSync(directory));
}
