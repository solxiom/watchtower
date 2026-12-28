/**
 * Appends observations to the lane's `reports/watch-observe.jsonl`.
 *
 * This is a report, not a journal of record: nothing reads it back and it takes
 * no lane lock. One line is one append, so two watchers cannot interleave.
 */
import {closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, writeSync} from 'node:fs';
import {dirname} from 'node:path';
import {buildLaneFilePath} from '../../../paths/index.js';
import {WATCH_OBSERVE_JOURNAL_PATH, type WatchObservation} from './watchObserveContracts.js';

export function appendObservation(laneDir: string, observation: WatchObservation): void {
    const path = buildLaneFilePath(laneDir, WATCH_OBSERVE_JOURNAL_PATH);
    mkdirSync(dirname(path), {recursive: true});
    if (!lstatSync(dirname(path)).isDirectory()) throw new Error('The lane reports path is not a directory.');
    const {O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK, O_WRONLY} = constants;
    const descriptor = openSync(path, O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK | O_WRONLY, 0o644);
    try {
        if (!fstatSync(descriptor).isFile()) throw new Error('The observation report is not a regular file.');
        const line = Buffer.from(`${JSON.stringify(observation)}\n`, 'utf8');
        if (writeSync(descriptor, line) !== line.length) throw new Error('The observation was not written whole.');
    } finally {
        closeSync(descriptor);
    }
}
