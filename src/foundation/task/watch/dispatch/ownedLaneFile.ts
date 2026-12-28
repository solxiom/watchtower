/**
 * Reads a lane file that grants launch authority.
 *
 * The lane capsule and the worker routes decide that a paid agent starts and
 * under which account, so their bytes are trusted only from a regular file that
 * belongs to the account running the watcher and that other users cannot write.
 */
import {closeSync, constants, fstatSync, openSync, readFileSync} from 'node:fs';
import {buildLaneFilePath} from '../../../paths/index.js';

const MAX_BYTES = 1024 * 1024;
const OTHER_WRITABLE = 0o002;

/** `null` when absent; throws when the file exists but cannot be trusted. */
export function readOwnedLaneFile(laneDir: string, relativePath: string): string | null {
    let descriptor: number;
    try {
        descriptor = openSync(buildLaneFilePath(laneDir, relativePath), constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
    try {
        const stat = fstatSync(descriptor);
        if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error(`${relativePath} is not a bounded regular file.`);
        if (stat.uid !== process.geteuid?.() || (stat.mode & OTHER_WRITABLE) !== 0) {
            throw new Error(`${relativePath} must belong to the watcher's account and must not be writable by other users.`);
        }
        return readFileSync(descriptor, 'utf8');
    } finally {
        closeSync(descriptor);
    }
}
