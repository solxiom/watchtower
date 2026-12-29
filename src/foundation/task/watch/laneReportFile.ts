/**
 * Appends one JSON line to a lane file that is not a journal of record.
 *
 * It takes no lane lock: one line is one append, so the watcher and an operator
 * command cannot interleave. It never follows a link.
 */
import {closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, writeSync} from 'node:fs';
import {dirname} from 'node:path';
import {buildLaneFilePath} from '../../paths/index.js';

export function appendLaneLine(laneDir: string, relativePath: string, value: object): void {
    const path = buildLaneFilePath(laneDir, relativePath);
    mkdirSync(dirname(path), {recursive: true});
    if (!lstatSync(dirname(path)).isDirectory()) throw new Error(`The directory of ${relativePath} is not a directory.`);
    const {O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK, O_WRONLY} = constants;
    const descriptor = openSync(path, O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK | O_WRONLY, 0o644);
    try {
        if (!fstatSync(descriptor).isFile()) throw new Error(`${relativePath} is not a regular file.`);
        const line = Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
        if (writeSync(descriptor, line) !== line.length) throw new Error(`A line of ${relativePath} was not written whole.`);
    } finally {
        closeSync(descriptor);
    }
}
