/**
 * Accepted commits that nothing proves to be published.
 *
 * What is open is derived from the acceptances in the effect journal and the commits
 * their events name; a verified push or Git closes it. So a lost coordinator journal
 * hides nothing: its `publication-partial` events only add why a push was given up. All
 * of it survives a restart, and a person's own push ends it.
 */
import type {RepositoryBinding} from '../../../../contracts/types.js';
import {nodeEffectFileSystem, readEffectJournal} from '../../../effect/index.js';
import {readWorkerEventJournal, remoteTracksCommit, upstreamRemote} from '../../../gitAcceptance/index.js';
import {readPublicationPartials} from './publicationPartialJournal.js';
import {acceptReport, type WatchAcceptReport} from './watchAcceptContracts.js';
import {declaredCommits} from './watchAcceptEvidence.js';
import {publishedRepositories, recordedAcceptEvents} from './watchAcceptHistory.js';

type Repository = Pick<RepositoryBinding, 'id' | 'path' | 'branch'>;

export interface OpenPublications {
    readonly reports: readonly WatchAcceptReport[];
    /** Whether the journal that names given-up pushes could be read, or nothing says that it should exist. */
    readonly recordReadable: boolean;
}

export class UnpublishedAccepts {
    /** A commit that was published once stays so for this attachment, which saves Git calls. */
    private readonly proven = new Set<string>();

    constructor(private readonly laneDir: string, private readonly repositories: () => readonly Repository[]) {}

    /** Throws when the acceptances themselves cannot be read. */
    async read(): Promise<OpenPublications> {
        const {laneDir} = this;
        const recorded = recordedAcceptEvents(laneDir);
        const events = readWorkerEventJournal(laneDir, nodeEffectFileSystem).filter(({eventId}) => recorded.has(eventId));
        if (events.length !== recorded.size) throw new Error('The worker journal lacks an accept event that the effect journal recorded.');
        const reasons = this.givenUp();
        const reports: WatchAcceptReport[] = [];
        for (const event of events) {
            const pushed = publishedRepositories(laneDir, event.eventId);
            const open: string[] = [];
            for (const [repositoryId, sha] of declaredCommits(event)) {
                if (!pushed.has(repositoryId) && !await this.isPublished(repositoryId, sha)) open.push(`${repositoryId}@${sha}`);
            }
            if (open.length === 0) continue;
            const known = reasons?.get(event.eventId);
            reports.push(acceptReport({eventId: event.eventId, batchId: event.payload.batch}, 'publication-escalated',
                known?.reason ?? 'GIT_PUSH_PARTIAL', known?.detail ?? open.join('; ')));
        }
        // A lane whose accepts are all published never needed the journal.
        return {reports, recordReadable: reasons !== null || (reports.length === 0 && this.journalMissing)};
    }

    private journalMissing = false;

    private givenUp(): ReadonlyMap<string, {readonly reason: string; readonly detail: string}> | null {
        this.journalMissing = false;
        try {
            const partials = readPublicationPartials(this.laneDir);
            this.journalMissing = partials === null;
            return partials === null ? null : new Map(partials.map(({eventId, pending}) => [eventId, {
                reason: pending[0].reason, detail: pending.map(({repositoryId, sha, reason}) => `${repositoryId}@${sha}: ${reason}`).join('; ')
            }]));
        } catch {
            return null;
        }
    }

    /** Only a proof counts: an unknown repository or remote leaves the push open. */
    private async isPublished(repositoryId: string, sha: string): Promise<boolean> {
        const key = `${repositoryId}@${sha}`;
        if (this.proven.has(key)) return true;
        const repository = this.repositories().find(({id}) => id === repositoryId);
        if (repository === undefined) return false;
        const remote = await upstreamRemote(repository.path, repository.branch).catch(() => null);
        const published = remote !== null && await remoteTracksCommit(repository.path, remote, repository.branch, sha).catch(() => false);
        if (published) this.proven.add(key);
        return published;
    }
}
