/**
 * The two predecessors a capsule rests on, as the lane has them now: the pinned
 * pack-index generation (CA-02) and the coordinator-journal checkpoint its
 * projections derive from (CA-03).
 *
 * A reviewer accepts exactly these values, and an acceptance of anything else is
 * stale. A generation is immutable, so it only ever has revision 1; a journal is
 * append-only, so its revision counts its events.
 */
import type {PackIndexProvenance} from '../../../../contracts/decision.js';
import {JournalError} from '../../../../contracts/runtimeJournal.js';
import {parseJournal} from '../../../index/runtime/index.js';
import {PACK_INDEX_COMPILER_VERSION} from '../../../pack/index.js';
import {buildLaneFilePath} from '../../../paths/index.js';
import {semanticDigest} from '../../../schemaComposition/index.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';
import type {DispatchPack} from '../dispatch/watchDispatchPack.js';
import type {AcceptanceSubject, AcceptanceSubjects} from './dispatchAuthorizationContracts.js';

const COORDINATOR_JOURNAL = 'coordinator/journal/coordinator-events.jsonl';

export interface SubjectLane {
    readonly laneDir: string;
    readonly laneId: string;
    readonly indexId: string;
    readonly pack: DispatchPack;
}

export function readAcceptanceSubjects(lane: SubjectLane): AcceptanceSubjects {
    const {packSealId, manifestDigest} = packProvenance(lane.pack);
    return {
        index: {
            subjectKind: 'index', subjectId: lane.indexId, subjectRevision: 1, subjectDigest: manifestDigest,
            packSealId, journalIdentity: null
        },
        projection: journalSubject(lane, packSealId)
    };
}

/** Preflight refuses a generation built by any other compiler version. */
export function packProvenance({identity}: DispatchPack): PackIndexProvenance {
    return {
        packSealId: identity.packSealId, manifestDigest: identity.manifestDigest as PackIndexProvenance['manifestDigest'],
        compilerVersion: PACK_INDEX_COMPILER_VERSION
    };
}

function journalSubject({laneDir, laneId}: SubjectLane, packSealId: string): AcceptanceSubject {
    const journal = readJournal(laneDir);
    if (journal.partialTail || journal.events.some((event) => event.laneId !== laneId)) {
        throw unusable('it ends in a partial record or holds another lane\'s events');
    }
    const checkpoint = semanticDigest({
        lastSequence: journal.events.length - 1, lastEventId: journal.events.at(-1)?.eventId ?? null,
        byteLength: journal.byteLength, journalIdentity: journal.identityHash
    });
    return {
        subjectKind: 'projection', subjectId: journal.identityHash, subjectRevision: journal.events.length + 1,
        subjectDigest: checkpoint as AcceptanceSubject['subjectDigest'], packSealId, journalIdentity: journal.identityHash
    };
}

function readJournal(laneDir: string): ReturnType<typeof parseJournal> {
    try {
        return parseJournal(buildLaneFilePath(laneDir, COORDINATOR_JOURNAL));
    } catch (error) {
        if (error instanceof JournalError) throw unusable(`${error.reason}: ${error.message}`);
        throw error;
    }
}

function unusable(detail: string): WatchDispatchRefusal {
    return new WatchDispatchRefusal('DISPATCH_AUTHORIZE_LANE_STATE_INVALID', `${COORDINATOR_JOURNAL} cannot be accepted: ${detail}.`);
}
