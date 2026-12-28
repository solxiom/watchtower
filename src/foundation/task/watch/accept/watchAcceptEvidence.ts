/**
 * Resolves a poll candidate to the durable `accept` record it names.
 *
 * A candidate carries no payload, so authority is read from the worker journal
 * itself: the record at the candidate's sequence must carry its event ID. The
 * lane records no reviewer launch, so "the bound reviewer session" is proved
 * only as far as the journals allow: the role is reviewer, and the session is
 * neither the one the watcher launched to implement the batch nor one that
 * reported on it as an implementer.
 */
import type {TriggerCandidate} from '../../../../contracts/coordinatorReplay.js';
import {WORKER_EVENT_JOURNAL_PATH, type WorkerEventRecord} from '../../../../contracts/events.js';
import {nodeEffectFileSystem} from '../../../effect/index.js';
import {readWorkerEventJournal} from '../../../gitAcceptance/index.js';
import {parseJournal} from '../../../index/runtime/index.js';
import {buildLaneFilePath} from '../../../paths/index.js';
import {isJsonObject} from '../../../schemaComposition/index.js';
import {WatchAcceptRefusal} from './watchAcceptContracts.js';

const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

export interface AcceptEvidence {
    readonly event: WorkerEventRecord;
    /** The whole journal the event was resolved from. */
    readonly records: readonly WorkerEventRecord[];
    /** A later reviewer verdict for the same batch, or `null` when this one governs. */
    readonly supersededBy: WorkerEventRecord | null;
}

export function readAcceptEvidence(laneDir: string, laneId: string, candidate: TriggerCandidate): AcceptEvidence {
    if (candidate.stream !== 'worker') throw unresolved('An accept is authoritative only in the worker journal.');
    const records = readWholeJournal(laneDir);
    const event = records[candidate.sequence];
    if (event === undefined || event.eventId !== candidate.eventId || event.type !== 'accept' || event.laneId !== laneId) {
        throw unresolved(`The worker journal holds no accept ${candidate.eventId} for this lane at sequence ${candidate.sequence}.`);
    }
    const supersededBy = records.slice(candidate.sequence + 1).find(({type, payload}) => payload.role === 'reviewer'
        && payload.batch === event.payload.batch && (type === 'accept' || type === 'reject')) ?? null;
    return {event, records, supersededBy};
}

export function requireIndependentReviewer({event, records}: AcceptEvidence, implementerSession: string): void {
    const {role, session, batch} = event.payload;
    if (role !== 'reviewer') throw mismatch('Only a reviewer may accept a batch.');
    const implemented = records.some(({payload}) =>
        payload.role === 'implementer' && payload.batch === batch && payload.session === session);
    if (implemented || session === implementerSession) {
        throw mismatch(`Session ${session} implemented ${batch}, so it cannot accept it.`);
    }
}

/** The declared commit of each repository. Emptiness is the commit-set validator's question. */
export function declaredCommits({payload}: WorkerEventRecord): ReadonlyMap<string, string> {
    const commits: unknown = payload.commits ?? {};
    if (!isJsonObject(commits)) throw invalidCommits();
    const declared = new Map<string, string>();
    for (const [repositoryId, sha] of Object.entries(commits)) {
        if (typeof sha !== 'string' || !COMMIT.test(sha)) throw invalidCommits();
        declared.set(repositoryId, sha);
    }
    return declared;
}

/** `parseJournal` proves contiguity and a complete tail; the acceptance reader proves the worker shape. */
function readWholeJournal(laneDir: string): readonly WorkerEventRecord[] {
    if (parseJournal(buildLaneFilePath(laneDir, WORKER_EVENT_JOURNAL_PATH)).partialTail) {
        throw unresolved('The worker journal ends in a partial record, so a later verdict may be unread.');
    }
    return readWorkerEventJournal(laneDir, nodeEffectFileSystem);
}

function invalidCommits(): WatchAcceptRefusal {
    return new WatchAcceptRefusal('WATCH_ACCEPT_COMMITS_INVALID', 'commits must map repository IDs to full Git hashes.');
}

function unresolved(message: string): WatchAcceptRefusal {
    return new WatchAcceptRefusal('WATCH_ACCEPT_EVENT_UNRESOLVED', message);
}

function mismatch(message: string): WatchAcceptRefusal {
    return new WatchAcceptRefusal('GIT_OWNERSHIP_MISMATCH', message);
}
