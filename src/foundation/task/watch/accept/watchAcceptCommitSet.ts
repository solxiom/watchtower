/**
 * Builds and proves the commit set a reviewer `accept` declares
 * (`docs/spec/v1-contracts.md` §10).
 *
 * The lane records no review baseline, so the nearest proven one is used: the
 * latest commit an earlier recorded acceptance names on the same history, or the
 * pack's source baseline. `GitAcceptanceAdapter` stays the validator of
 * existence, ancestry, tree, and completeness; this module supplies its expected
 * tree and adds what a path list cannot show.
 *
 * Between the baseline and the commit, a path only another unaccepted batch
 * claims is refused, because publishing the commit would publish unreviewed
 * work. A path that no batch claims is tolerated, as dispatch tolerates it: the
 * pack, reviewer records, and operator commits share the branch.
 */
import type {CommitSet, CommitSetValidationResult, RepositoryCommitProposal} from '../../../../contracts/gitAcceptance.js';
import type {BatchRepositoryClaim} from '../../../../contracts/indexQuery.js';
import type {RepositoryBinding} from '../../../../contracts/types.js';
import {resourcePathsOverlap} from '../../../bindings/index.js';
import {nodeGitAcceptanceInspector as git} from '../../../gitAcceptance/index.js';
import type {DispatchPack} from '../dispatch/watchDispatchPack.js';
import {WatchAcceptRefusal} from './watchAcceptContracts.js';

export interface AcceptScope {
    readonly batchId: string;
    readonly pack: DispatchPack;
    readonly repositories: readonly RepositoryBinding[];
    readonly baselines: Readonly<Record<string, {readonly revision?: unknown} | undefined>>;
    readonly acceptedBatchIds: ReadonlySet<string>;
    /** Commits per repository named by events whose acceptance was recorded. */
    readonly acceptedCommits: ReadonlyMap<string, readonly string[]>;
}

export type CommitSetValidator = (
    proposed: CommitSet, repositories: readonly RepositoryBinding[]
) => Promise<CommitSetValidationResult>;

export async function requireCompleteCommitSet(
    declared: ReadonlyMap<string, string>, scope: AcceptScope, validate: CommitSetValidator
): Promise<void> {
    const claimed = scope.repositories.filter(({id}) => claimsOf(scope, id).length > 0);
    const commits: RepositoryCommitProposal[] = [];
    for (const [repositoryId, sha] of declared) commits.push(await proposalFor(repositoryId, sha, claimed, scope));
    const required: RepositoryBinding[] = [];
    for (const repository of claimed) {
        if (declared.has(repository.id) || await changedWithoutCommit(repository, scope)) required.push(repository);
    }
    const {ok, errors} = await validate({commits}, required);
    if (!ok) throw new WatchAcceptRefusal(errors[0].reason, errors.map(({message}) => message).join(' '));
    for (const repository of claimed) {
        const commit = commits.find(({repositoryId}) => repositoryId === repository.id);
        if (commit !== undefined) await requireOwnRange(commit, repository, scope);
    }
}

/** An unbound repository or missing commit keeps an empty expectation; the validator names that failure. */
async function proposalFor(
    repositoryId: string, sha: string, claimed: readonly RepositoryBinding[], scope: AcceptScope
): Promise<RepositoryCommitProposal> {
    const repository = claimed.find(({id}) => id === repositoryId);
    if (repository === undefined && scope.repositories.some(({id}) => id === repositoryId)) {
        throw new WatchAcceptRefusal('WATCH_ACCEPT_REPOSITORY_UNCLAIMED',
            `${scope.batchId} has no write claim on ${repositoryId}, so it cannot list a commit there.`);
    }
    if (repository === undefined || !await git.commitExists(repository.path, sha)) {
        return {repositoryId, sha, expectedBase: '', expectedFiles: []};
    }
    const expectedBase = await baselineOf(repository, sha, scope);
    const before = await pathsAt(repository, expectedBase);
    const after = await pathsAt(repository, sha);
    const expectedFiles = [...new Set([...before, ...after])].filter((path) => before.has(path) === after.has(path)
        || (foreignClaim(repositoryId, path, scope) === null ? after : before).has(path));
    return {repositoryId, sha, expectedBase, expectedFiles};
}

/** The tree comparison sees added and removed paths; this sees modified ones, and the bound branch. */
async function requireOwnRange(
    {sha, expectedBase, repositoryId}: RepositoryCommitProposal, repository: RepositoryBinding, scope: AcceptScope
): Promise<void> {
    if (!await descends(repository, sha, `refs/heads/${repository.branch}`)) {
        throw new WatchAcceptRefusal('GIT_ANCESTRY_INVALID', `${sha} is not on the bound branch ${repository.branch} of ${repositoryId}.`);
    }
    const changed = await changedBetween(repository, expectedBase, sha);
    for (const path of changed) {
        const owner = foreignClaim(repositoryId, path, scope);
        if (owner !== null) {
            throw new WatchAcceptRefusal('GIT_UNEXPECTED_FILES',
                `${repositoryId}:${path} belongs to ${owner}, which is not accepted; publishing ${sha} would publish it unreviewed.`);
        }
    }
    if (!changed.some((path) => overlapsAny(claimsOf(scope, repositoryId), path))) {
        throw new WatchAcceptRefusal('WATCH_ACCEPT_NO_CLAIMED_CHANGE',
            `${sha} changes nothing ${scope.batchId} claims in ${repositoryId} since ${expectedBase}.`);
    }
}

/** A claimed repository the batch changed must be listed; work of accepted batches is not this one's. */
async function changedWithoutCommit(repository: RepositoryBinding, scope: AcceptScope): Promise<boolean> {
    const tip = `refs/heads/${repository.branch}`;
    const changed = await changedBetween(repository, await baselineOf(repository, tip, scope), tip);
    const accepted = writeClaims(scope, repository.id).filter(({batchId}) => scope.acceptedBatchIds.has(batchId));
    return changed.some((path) => overlapsAny(claimsOf(scope, repository.id), path) && !overlapsAny(accepted, path));
}

async function baselineOf(repository: RepositoryBinding, commit: string, scope: AcceptScope): Promise<string> {
    const revision = scope.baselines[repository.id]?.revision;
    if (typeof revision !== 'string' || revision === '') {
        throw new WatchAcceptRefusal('WATCH_ACCEPT_BASELINE_UNAVAILABLE', `The pack records no source baseline for ${repository.id}.`);
    }
    let base = revision;
    for (const accepted of scope.acceptedCommits.get(repository.id) ?? []) {
        if (accepted !== commit && await descends(repository, base, accepted)
            && await descends(repository, accepted, commit)) base = accepted;
    }
    return base;
}

/** An unanswerable question is not a proof of ancestry. */
async function descends(repository: RepositoryBinding, ancestor: string, descendant: string): Promise<boolean> {
    const answer = await git.isAncestor(repository.path, ancestor, descendant);
    return answer.ok && answer.value;
}

async function changedBetween(repository: RepositoryBinding, base: string, commit: string): Promise<readonly string[]> {
    const changed = await git.changedPathsSince(repository.path, `${base}..${commit}`);
    if (changed === null) throw unreadable(repository, base);
    return changed;
}

async function pathsAt(repository: RepositoryBinding, commit: string): Promise<ReadonlySet<string>> {
    const tree = await git.treeFiles(repository.path, commit, '');
    if (tree === null) throw unreadable(repository, commit);
    return new Set(tree.map(({path}) => path));
}

/** The unaccepted batch that alone claims `path`, or `null` when changing it is not a violation. */
function foreignClaim(repositoryId: string, path: string, scope: AcceptScope): string | null {
    const owners = writeClaims(scope, repositoryId).filter((claim) => overlapsAny([claim], path));
    if (owners.some(({batchId}) => batchId === scope.batchId || scope.acceptedBatchIds.has(batchId))) return null;
    return owners[0]?.batchId ?? null;
}

function claimsOf(scope: AcceptScope, repositoryId: string): readonly BatchRepositoryClaim[] {
    return writeClaims(scope, repositoryId).filter(({batchId}) => batchId === scope.batchId);
}

function writeClaims({pack}: AcceptScope, repositoryId: string): readonly BatchRepositoryClaim[] {
    return pack.claims.filter((claim) => claim.repositoryId === repositoryId && claim.access === 'write');
}

function overlapsAny(claims: readonly BatchRepositoryClaim[], path: string): boolean {
    return claims.some(({paths}) => paths.some((claimed) => resourcePathsOverlap(claimed, path)));
}

function unreadable(repository: RepositoryBinding, revision: string): WatchAcceptRefusal {
    return new WatchAcceptRefusal('WATCH_ACCEPT_BASELINE_UNAVAILABLE', `${revision} could not be compared in ${repository.id}.`);
}
