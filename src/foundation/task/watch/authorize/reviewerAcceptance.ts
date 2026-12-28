/**
 * Resolves the two independent acceptance records from committed reviewer files.
 *
 * The command writes no verdict. A reviewer commits one JSON document per
 * predecessor in a repository bound to the lane; its repository, path, digest,
 * and committed state are proved here from the file and Git, and everything else
 * is the reviewer's own statement. `decisionPredecessor.ts` stays the only judge
 * of whether the pair is sufficient for the lane's current state.
 *
 * Git proves that the bytes are committed, not who wrote them. Reviewer
 * independence is what the record states, as for every other acceptance record.
 */
import {existsSync} from 'node:fs';
import {basename, dirname, isAbsolute, join, relative, sep} from 'node:path';
import {DecisionEnvelopeError} from '../../../lane/coordinator/decisionEnvelopeErrors.js';
import {
    validateAuthoritativePredecessors, validateCurrentState, validatePredecessorEvidence
} from '../../../lane/coordinator/decisionPredecessor.js';
import {fileDigest, nodePackFileSystem, nodePackGitInspector} from '../../../pack/index.js';
import {canonicalizePath} from '../../../paths/index.js';
import {hasDuplicateJsonObjectKey} from '../../../schemaComposition/jsonDuplicateKeyDetector.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';
import {packProvenance, type SubjectLane} from './acceptanceSubjects.js';
import type {AcceptancePaths, AcceptanceSubjects, DispatchAuthorizeReason} from './dispatchAuthorizationContracts.js';

const MAX_RECORD_BYTES = 64 * 1024;
/** Everything the reviewer states. The file cannot contain its own location or digest. */
const RECORD_KEYS = [
    'independent', 'journalIdentity', 'packSealId', 'reviewerRole', 'reviewerSessionId', 'schemaVersion',
    'subjectDigest', 'subjectId', 'subjectKind', 'subjectRevision', 'verdict'
] as const;

export type ReviewerRecord = Readonly<Record<typeof RECORD_KEYS[number], unknown>> & {
    readonly repository: string;
    readonly path: string;
    readonly digest: string;
    readonly committed: true;
};

export interface ReviewerRecords {
    readonly index: ReviewerRecord;
    readonly projection: ReviewerRecord;
}

/** The three predecessor members of a capsule's `currentState`. */
export interface PredecessorState {
    readonly predecessorEvidence: unknown;
    readonly predecessorCurrentState: unknown;
    readonly predecessorAcceptanceRecords: readonly [unknown, unknown];
}

export async function readReviewerRecords(
    paths: AcceptancePaths, checkouts: ReadonlyMap<string, string>
): Promise<ReviewerRecords> {
    return {index: await readRecord(paths.index, checkouts), projection: await readRecord(paths.projection, checkouts)};
}

/** Throws unless the records accept exactly the lane's current predecessors. */
export function bindPredecessors(lane: SubjectLane, subjects: AcceptanceSubjects, records: ReviewerRecords): PredecessorState {
    const {index, projection} = subjects;
    const current = {
        index: {
            state: 'accepted', indexId: index.subjectId, laneId: lane.laneId, revision: index.subjectRevision,
            packIndex: packProvenance(lane.pack), acceptance: reference(records.index)
        },
        projections: {
            state: 'accepted', laneId: lane.laneId, revision: projection.subjectRevision,
            journalIdentity: projection.subjectId, checkpointDigest: projection.subjectDigest, acceptance: reference(records.projection)
        }
    };
    const evidence = {
        index: {...current.index, acceptance: provenance(records.index)},
        projections: {...current.projections, acceptance: provenance(records.projection)}
    };
    const pair = [records.index, records.projection] as const;
    try {
        validateAuthoritativePredecessors(
            validatePredecessorEvidence(evidence, lane.laneId), validateCurrentState(current, lane.laneId), pair, lane.laneId);
    } catch (error) {
        if (!(error instanceof DecisionEnvelopeError)) throw error;
        throw refusal('DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID', `${error.subject}: ${error.message}`);
    }
    return {predecessorEvidence: evidence, predecessorCurrentState: current, predecessorAcceptanceRecords: pair};
}

async function readRecord(file: string, checkouts: ReadonlyMap<string, string>): Promise<ReviewerRecord> {
    const {repository, root, path} = locate(file, checkouts);
    const authorization = nodePackFileSystem.authorizeContained(root, path, 'file');
    if (authorization === 'missing') throw refusal('DISPATCH_AUTHORIZE_ACCEPTANCE_MISSING', `${path} does not exist.`);
    if (authorization !== 'ok') throw refusal('DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID', `${path} is not a regular file inside ${repository}.`);
    const bytes = nodePackFileSystem.readFile(join(root, path));
    const statement = parseStatement(path, bytes);
    const tracked = await nodePackGitInspector.isTracked(root, path);
    const committed = await nodePackGitInspector.committedMatches(root, path);
    if (!tracked.ok || !tracked.value || !committed.ok || !committed.value) {
        throw refusal('DISPATCH_AUTHORIZE_ACCEPTANCE_UNCOMMITTED', `${path} must be committed to ${repository} without local changes.`);
    }
    return {...statement, repository, path, digest: fileDigest(bytes), committed: true};
}

function locate(file: string, checkouts: ReadonlyMap<string, string>): {
    readonly repository: string; readonly root: string; readonly path: string;
} {
    if (!existsSync(dirname(file))) throw refusal('DISPATCH_AUTHORIZE_ACCEPTANCE_MISSING', `${file} does not exist.`);
    const target = join(canonicalizePath(dirname(file)), basename(file));
    for (const [repository, checkout] of checkouts) {
        const root = canonicalizePath(checkout);
        const path = relative(root, target);
        if (path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) return {repository, root, path};
    }
    throw refusal('DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID', `${file} is in no repository bound to the lane.`);
}

function parseStatement(path: string, bytes: Uint8Array): Readonly<Record<typeof RECORD_KEYS[number], unknown>> {
    const text = Buffer.from(bytes).toString('utf8');
    let value: unknown = null;
    if (bytes.byteLength <= MAX_RECORD_BYTES) {
        try { value = JSON.parse(text); } catch { value = null; }
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value) || hasDuplicateJsonObjectKey(text)
        || Object.keys(value).sort().join() !== RECORD_KEYS.join()) {
        throw refusal('DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID', `${path} is not a reviewer acceptance document.`);
    }
    return value as Readonly<Record<typeof RECORD_KEYS[number], unknown>>;
}

function reference({repository, path, digest}: ReviewerRecord) {
    return {repository, path, digest};
}

function provenance(record: ReviewerRecord) {
    return {...reference(record), verdict: record.verdict, reviewerSessionId: record.reviewerSessionId};
}

function refusal(reason: DispatchAuthorizeReason, message: string): WatchDispatchRefusal {
    return new WatchDispatchRefusal(reason, message);
}
