/**
 * The pinned pack generation as a dispatch sees it, and whether the bytes and
 * sources it was accepted against still hold.
 *
 * `classifyDrift` is the init-time rule: after init, accepted batches are
 * expected to change claimed paths. Here a changed source path is drift only
 * when it falls in the target batch's claims and in no accepted batch's claims.
 */
import {join} from 'node:path';
import type {ArtifactIndexEntry, BatchIndexEntry, BatchRepositoryClaim} from '../../../../contracts/indexQuery.js';
import {resourcePathsOverlap} from '../../../bindings/index.js';
import {IndexStore, type IndexIdentity} from '../../../index/index.js';
import {fileDigest, nodePackFileSystem, nodePackGitInspector} from '../../../pack/index.js';
import {buildLaneFilePath} from '../../../paths/index.js';

const MANIFEST_FILE = 'implementation-pack.json';

export interface DispatchPack {
    readonly identity: Pick<IndexIdentity, 'packSealId' | 'manifestDigest'>;
    readonly batches: ReadonlyMap<string, BatchIndexEntry>;
    readonly claims: readonly BatchRepositoryClaim[];
    readonly artifacts: readonly ArtifactIndexEntry[];
}

interface PackLocation {
    readonly pack: DispatchPack;
    readonly packRepositoryRoot: string;
    /** Pack directory relative to its repository. */
    readonly packPath: string;
}

type SourceBaselines = Readonly<Record<string, {readonly revision?: unknown} | undefined>>;

export interface DispatchDriftInput extends PackLocation {
    readonly batchId: string;
    readonly acceptedBatchIds: ReadonlySet<string>;
    /** Checkout of each repository bound to the lane. */
    readonly checkouts: ReadonlyMap<string, string>;
}

/** One generation is immutable, so callers may keep the result for an attachment. */
export async function loadDispatchPack(laneDir: string, indexId: string): Promise<DispatchPack> {
    const store = await IndexStore.openIndex(buildLaneFilePath(laneDir, join('coordinator', 'index', 'pack', indexId)));
    try {
        const tables = await store.indexTables();
        return Object.freeze({
            identity: store.identity, batches: tables.batchesById,
            claims: [...tables.repositoryClaimsByBatch.values()].flat(), artifacts: [...tables.artifactsByRef.values()]
        });
    } finally {
        await store.close();
    }
}

/** The first drift that forbids this dispatch, or `null`. An unanswerable question is drift. */
export async function findDispatchDrift(input: DispatchDriftInput): Promise<string | null> {
    return changedArtifact(input) ?? await changedSource(input);
}

function changedArtifact(input: DispatchDriftInput): string | null {
    const changed = input.pack.artifacts.find((artifact) => !holdsAcceptedBytes(input, artifact));
    return changed === undefined ? null : `The accepted pack file ${changed.path} is missing or changed.`;
}

function holdsAcceptedBytes({packPath, packRepositoryRoot}: PackLocation, artifact: ArtifactIndexEntry): boolean {
    const path = join(packPath, artifact.path);
    return nodePackFileSystem.authorizeContained(packRepositoryRoot, path, 'file') === 'ok'
        && fileDigest(nodePackFileSystem.readFile(join(packRepositoryRoot, path))) === artifact.sha256;
}

/** The source baselines of the accepted manifest, or `null` when its bytes no longer hold. */
export function acceptedSourceBaselines(input: PackLocation): SourceBaselines | null {
    const manifest = input.pack.artifacts.find(({path}) => path === MANIFEST_FILE);
    return manifest !== undefined && holdsAcceptedBytes(input, manifest) ? sourceBaselines(input) : null;
}

async function changedSource(input: DispatchDriftInput): Promise<string | null> {
    const revisions = sourceBaselines(input);
    for (const claim of input.pack.claims.filter(({batchId}) => batchId === input.batchId)) {
        const root = input.checkouts.get(claim.repositoryId);
        const revision = revisions[claim.repositoryId]?.revision;
        const changed = root === undefined || typeof revision !== 'string'
            ? null : await nodePackGitInspector.changedPathsSince(root, revision);
        if (changed === null) return `The source baseline of ${claim.repositoryId} could not be compared.`;
        const accepted = input.pack.claims.filter((other) =>
            other.repositoryId === claim.repositoryId && input.acceptedBatchIds.has(other.batchId));
        const drifted = changed.find((path) => overlaps(claim, path) && !accepted.some((other) => overlaps(other, path)));
        if (drifted !== undefined) return `${claim.repositoryId}:${drifted} changed since the pack baseline outside accepted work.`;
    }
    return null;
}

/** Read after the artifact check, which has proved these bytes are the accepted manifest. */
function sourceBaselines(input: PackLocation): SourceBaselines {
    if (!input.pack.artifacts.some(({path}) => path === MANIFEST_FILE)) return {};
    const bytes = nodePackFileSystem.readFile(join(input.packRepositoryRoot, input.packPath, MANIFEST_FILE));
    const manifest = JSON.parse(Buffer.from(bytes).toString('utf8')) as {
        readonly sourceBaselines?: Readonly<Record<string, {readonly revision?: unknown}>>;
    };
    return manifest.sourceBaselines ?? {};
}

function overlaps(claim: BatchRepositoryClaim, path: string): boolean {
    return claim.paths.some((claimed) => resourcePathsOverlap(claimed, path));
}
