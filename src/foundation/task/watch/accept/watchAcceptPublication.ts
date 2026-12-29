/**
 * Publishes the commits of a recorded acceptance (`v1-contracts.md` §5).
 *
 * Nothing here can revoke acceptance. A push that did not verify is retried on
 * later passes, up to `MAX_PUBLICATION_ATTEMPTS`; what still remains is then
 * handed over as one durable `publication-partial` event, so an unreachable
 * remote can neither hold the worker cursor forever nor be skipped silently.
 */
import type {WorkerEventRecord} from '../../../../contracts/events.js';
import type {RepositoryPublicationBinding} from '../../../../contracts/gitAcceptance.js';
import type {RepositoryBinding} from '../../../../contracts/types.js';
import type {EffectClock, EffectIdFactory} from '../../../effect/index.js';
import {
    remoteTracksCommit, upstreamRemote, type GitAcceptanceAdapter, type GitAcceptanceCycleContext
} from '../../../gitAcceptance/index.js';
import {PUBLISH_NO_CONTAINMENT, PUBLISH_UNCONTAINED} from './nonInteractivePublication.js';
import {publicationPartialRecorded, recordPublicationPartial, type PendingPush} from './publicationPartialJournal.js';
import {acceptReport, type WatchAcceptReport} from './watchAcceptContracts.js';
import {acceptAttempts, acceptCycleId, mayStillPush} from './watchAcceptHistory.js';

export const MAX_PUBLICATION_ATTEMPTS = 3;

export interface AcceptPublication {
    readonly laneDir: string;
    readonly event: WorkerEventRecord;
    readonly commits: ReadonlyMap<string, string>;
    /** Every repository bound to the lane, in declared order. */
    readonly repositories: readonly RepositoryBinding[];
    readonly adapter: GitAcceptanceAdapter;
    readonly cycle: (cycleId: string) => GitAcceptanceCycleContext;
    readonly clock: EffectClock;
    readonly ids: EffectIdFactory;
    /** Why a repository's last push failed, when the runner knows more than the effect journal. */
    readonly cause: (repositoryId: string) => string | null;
    /** Whether this host can contain a push. */
    readonly containable: () => boolean;
    /** Whether the watcher is stopping, so that an interrupted push is no failure of the remote. */
    readonly stopping: () => boolean;
}

interface Route {
    readonly pushes: readonly {readonly binding: RepositoryPublicationBinding; readonly sha: string}[];
    /** Accepted commits whose branch names no remote; retrying cannot help them. */
    readonly unroutable: readonly PendingPush[];
}

export async function publishAccepted(input: AcceptPublication): Promise<WatchAcceptReport> {
    const {laneDir, event} = input;
    const subject = {eventId: event.eventId, batchId: event.payload.batch};
    if (publicationPartialRecorded(laneDir, event.eventId)) {
        return acceptReport(subject, 'publication-escalated', 'GIT_PUSH_PARTIAL',
            'A publication-partial event already carries the remaining pushes.');
    }
    const route = await routeCommits(input);
    const failed = route.pushes.length === 0 ? [] : await push(input, route);
    const pending = [...route.unroutable, ...failed];
    if (pending.length === 0) return acceptReport(subject, 'accepted');
    const detail = pending.map(({repositoryId, sha, reason}) => `${repositoryId}@${sha}: ${reason}`).join('; ');
    // What is left of a push could still reach the remote, so only a person starts another.
    const left = failed.some(({reason}) => reason === PUBLISH_UNCONTAINED || reason === PUBLISH_NO_CONTAINMENT);
    const again = input.stopping() || acceptAttempts(laneDir, event.eventId, 'publish-commits') < MAX_PUBLICATION_ATTEMPTS;
    if (failed.length > 0 && !left && again) {
        return acceptReport(subject, 'publication-pending', pending[0].reason, detail);
    }
    recordPublicationPartial(laneDir, event, pending, input);
    return acceptReport(subject, 'publication-escalated', pending[0].reason, detail);
}

/** A commit its remote branch is already known to contain needs no push. */
async function routeCommits({repositories, commits}: AcceptPublication): Promise<Route> {
    const pushes: Route['pushes'][number][] = [];
    const unroutable: PendingPush[] = [];
    for (const repository of repositories) {
        const sha = commits.get(repository.id);
        if (sha === undefined) continue;
        const remote = await upstreamRemote(repository.path, repository.branch);
        if (remote === null) unroutable.push({repositoryId: repository.id, sha, reason: 'GIT_REMOTE_UNKNOWN'});
        else if (!await remoteTracksCommit(repository.path, remote, repository.branch, sha)) {
            pushes.push({binding: {...repository, remote}, sha});
        }
    }
    return {pushes, unroutable};
}

/** The recorded acceptance is the proof of validity, so the adapter is told the set was validated. */
async function push(input: AcceptPublication, {pushes: all}: Route): Promise<readonly PendingPush[]> {
    const pushable = input.containable();
    const refusalOf = ({binding}: Route['pushes'][number]): string | null => !pushable ? PUBLISH_NO_CONTAINMENT
        : mayStillPush(input.laneDir, input.event.eventId, binding.id) ? PUBLISH_UNCONTAINED : null;
    const refused = all.flatMap((one) => {
        const reason = refusalOf(one);
        return reason === null ? [] : [{repositoryId: one.binding.id, sha: one.sha, reason}];
    });
    const pushes = all.filter(({binding}) => !refused.some(({repositoryId}) => repositoryId === binding.id));
    return pushes.length === 0 ? refused : [...refused, ...await attemptPushes(input, pushes)];
}

async function attemptPushes(input: AcceptPublication, pushes: Route['pushes']): Promise<readonly PendingPush[]> {
    const attempt = acceptAttempts(input.laneDir, input.event.eventId, 'publish-commits') + 1;
    const commits = pushes.map(({binding, sha}) => ({repositoryId: binding.id, sha, expectedBase: '', expectedFiles: []}));
    const {repositoryResults} = await input.adapter.publishCommits(
        input.cycle(acceptCycleId(input.event.eventId, attempt)), {commits}, {ok: true, errors: []},
        pushes.map(({binding}) => binding));
    return repositoryResults.filter(({success}) => !success).map(({repositoryId, error}) => ({
        repositoryId, sha: input.commits.get(repositoryId) ?? '', reason: input.cause(repositoryId) ?? error ?? 'GIT_PUSH_FAILED'
    }));
}
