/**
 * What the scan accepts from the worker journal beyond "it is a durable event".
 *
 * Workers write this file, so it must not be able to speak for the coordinator:
 * a `coordinator-cycle-complete` or `specification-revision-activated` line here
 * would otherwise be ingested as lane history. Only the closed role/event
 * vocabulary of `docs/spec/v1.md` §13 passes, and a record outside it refuses the
 * poll, as a corrupt record does.
 */
import {realpathSync} from 'node:fs';
import {roleEventCompatibility} from '../../contracts/events.js';

export interface WorkerJournalRecord {
    readonly type: string;
    readonly payload: Record<string, unknown>;
}

export function isWorkerLifecycleEvent(event: WorkerJournalRecord): boolean {
    const {role, batch, session} = event.payload;
    return (role === 'implementer' || role === 'reviewer') && roleEventCompatibility[role].includes(event.type)
        && typeof batch === 'string' && batch !== '' && typeof session === 'string' && session !== '';
}

/** `true` when an existing journal resolves, through any symlink, outside its lane. */
export function escapesLane(laneDir: string, journalPath: string): boolean {
    let target: string;
    try {
        target = realpathSync(journalPath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
    }
    return !target.startsWith(`${realpathSync(laneDir)}/`);
}
