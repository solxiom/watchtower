/**
 * Applies one reviewer `accept` worker event on the mechanical watch path
 * (`docs/spec/coordinator-automation.md` §14.2, `v1-contracts.md` §4
 * `review-accept-v1`).
 *
 * It decides nothing: the reviewer already did. It resolves the durable event,
 * proves ownership and the commit set, and then `GitAcceptanceAdapter` — the
 * sole planner of both effects — records the acceptance and publishes. No
 * capsule is needed, because the event itself is the authority.
 *
 * Once acceptance is recorded for the event it is never judged again; a repeated
 * poll only finishes what publication left. Every failure becomes a report, so
 * one bad event cannot fail the poll that found it.
 */
import type {TriggerCandidate} from '../../../../contracts/coordinatorReplay.js';
import type {LaneRuntimeContext} from '../../../../contracts/taskRuntime.js';
import type {RepositoryBinding} from '../../../../contracts/types.js';
import {nodeEffectFileSystem, type EffectClock, type EffectIdFactory, type EffectTaskRunner} from '../../../effect/index.js';
import {GitAcceptanceAdapter, type GitAcceptanceCycleContext} from '../../../gitAcceptance/index.js';
import {canContainRuns} from '../../../runtime/index.js';
import {semanticDigest} from '../../../schemaComposition/index.js';
import type {PinnedDispatchRuntime} from '../dispatch/watchDispatchLaunch.js';
import {acceptedSourceBaselines, type DispatchPack} from '../dispatch/watchDispatchPack.js';
import type {DispatchLaneBindings} from '../dispatch/watchLaneBindings.js';
import {verifiedAcceptedTargets} from '../watchJournalReaders.js';
import {requireCompleteCommitSet} from './watchAcceptCommitSet.js';
import {acceptReport, WatchAcceptRefusal, type WatchAcceptReport} from './watchAcceptContracts.js';
import {declaredCommits, readAcceptEvidence, requireIndependentAccount, requireIndependentReviewer, type AcceptEvidence} from './watchAcceptEvidence.js';
import {acceptAttempts, acceptCycleId, recordedAcceptEvents} from './watchAcceptHistory.js';
import {publicationRunner, type PublicationPolicy, type PublicationRunner} from './nonInteractivePublication.js';
import {publishAccepted} from './watchAcceptPublication.js';

const MAX_RECORD_ATTEMPTS = 3;

export interface WatchAcceptApplierOptions {
    readonly pack: () => Promise<DispatchPack>;
    readonly bindings: () => Pick<DispatchLaneBindings, 'tmuxPrefix' | 'packRepositoryRoot' | 'packPath'>;
    /** Every repository bound to the lane, in declared order. */
    readonly repositories: () => readonly RepositoryBinding[];
    readonly runtime: Pick<PinnedDispatchRuntime, 'target' | 'actions'>;
    readonly runner: EffectTaskRunner;
    readonly publication: PublicationPolicy;
    readonly clock: EffectClock;
    readonly ids: EffectIdFactory;
}

/** One governing accept event and the adapter call context every attempt for it shares. */
interface AcceptCycle {
    readonly evidence: AcceptEvidence;
    readonly laneDir: string;
    readonly commits: ReadonlyMap<string, string>;
    readonly adapter: GitAcceptanceAdapter;
    readonly runner: PublicationRunner;
    readonly stop: AbortSignal | undefined;
    readonly cycle: (cycleId: string) => GitAcceptanceCycleContext;
}

export class WatchAcceptApplier {
    private pack: DispatchPack | null = null;

    constructor(private readonly options: WatchAcceptApplierOptions) {}

    /** `stop` ends a push that is under way. Nothing else here can be interrupted. */
    async apply(candidate: TriggerCandidate, context: LaneRuntimeContext, stop?: AbortSignal): Promise<WatchAcceptReport> {
        try {
            const evidence = readAcceptEvidence(context.laneDir, context.laneId, candidate);
            if (evidence.supersededBy !== null) {
                const {type, eventId} = evidence.supersededBy;
                return acceptReport(candidate, 'superseded', null, `A later reviewer ${type} ${eventId} governs this batch.`);
            }
            const accept = this.cycleFor(evidence, context, stop);
            if (!recordedAcceptEvents(context.laneDir).has(candidate.eventId)) {
                await this.requireValid(accept);
                await record(accept);
            }
            return await this.publish(accept);
        } catch (error) {
            return acceptReport(candidate, 'refused', reasonOf(error), messageOf(error));
        }
    }

    private cycleFor(evidence: AcceptEvidence, context: LaneRuntimeContext, stop: AbortSignal | undefined): AcceptCycle {
        const {event} = evidence;
        const {clock, ids, runtime} = this.options;
        const runner = publicationRunner(this.options.runner, {...this.options.publication, stop});
        const {laneDir, laneId} = context;
        const snapshotDigest = semanticDigest({acceptEventId: event.eventId, commits: event.payload.commits ?? {}});
        return {
            evidence, laneDir, runner, stop, commits: declaredCommits(event),
            adapter: new GitAcceptanceAdapter({
                files: nodeEffectFileSystem, clock, ids, runner, actions: runtime.actions(context), target: runtime.target(context)
            }),
            cycle: (cycleId) => ({
                laneDir, laneId, cycleId, snapshotDigest, policyVersion: event.policyVersion, runtimeContext: context
            })
        };
    }

    /** Every refusal here precedes the lane lock and the first journal record. */
    private async requireValid({evidence, commits, laneDir, adapter}: AcceptCycle): Promise<void> {
        const batchId = evidence.event.payload.batch;
        const pack = this.pack ??= await this.options.pack();
        if (!pack.batches.has(batchId)) {
            throw new WatchAcceptRefusal('WATCH_ACCEPT_BATCH_UNKNOWN', `The accepted pack has no batch ${batchId}.`);
        }
        const bindings = this.options.bindings();
        requireIndependentReviewer(evidence, `${bindings.tmuxPrefix}-batch-${batchId}`);
        requireIndependentAccount(evidence, laneDir);
        const baselines = acceptedSourceBaselines({pack, ...bindings});
        if (baselines === null) {
            throw new WatchAcceptRefusal('WATCH_ACCEPT_BASELINE_UNAVAILABLE', 'The accepted pack manifest is missing or changed.');
        }
        await requireCompleteCommitSet(commits, {
            batchId, pack, baselines, repositories: this.options.repositories(),
            acceptedBatchIds: verifiedAcceptedTargets(laneDir), acceptedCommits: acceptedCommits(evidence, laneDir)
        }, (proposed, repositories) => adapter.validateCommitSet(proposed, repositories));
    }

    /** Acceptance is already durable here, so a failure is never reported as a refusal of it. */
    private async publish({evidence: {event}, laneDir, commits, adapter, cycle, runner, stop}: AcceptCycle): Promise<WatchAcceptReport> {
        const {clock, ids} = this.options;
        try {
            return await publishAccepted({
                laneDir, event, commits, repositories: this.options.repositories(), adapter, cycle, clock, ids,
                cause: (repositoryId) => runner.cause(repositoryId),
                containable: this.options.publication.containable ?? canContainRuns, stopping: () => stop?.aborted === true
            });
        } catch (error) {
            return acceptReport({eventId: event.eventId, batchId: event.payload.batch}, 'publication-pending',
                reasonOf(error), messageOf(error));
        }
    }
}

async function record({evidence: {event}, laneDir, adapter, cycle}: AcceptCycle): Promise<void> {
    const attempt = acceptAttempts(laneDir, event.eventId, 'record-acceptance') + 1;
    if (attempt > MAX_RECORD_ATTEMPTS) {
        throw new WatchAcceptRefusal('WATCH_ACCEPT_ATTEMPTS_EXHAUSTED',
            `Recording this acceptance failed ${MAX_RECORD_ATTEMPTS} times; a new accept event starts over.`);
    }
    const cycleId = acceptCycleId(event.eventId, attempt);
    const outcome = await adapter.acceptProposal(cycle(cycleId), {
        laneId: event.laneId, batchId: event.payload.batch, cycleId, reviewerSessionId: event.payload.session
    });
    // Each attempt has a new key, so a replay can only be the batch's own verified acceptance.
    if (outcome.status === 'applied' || outcome.status === 'replayed') return;
    throw new WatchAcceptRefusal(outcome.reason, outcome.message);
}

/** Commits of recorded acceptances, which later batches build on. */
function acceptedCommits({records}: AcceptEvidence, laneDir: string): ReadonlyMap<string, readonly string[]> {
    const recorded = recordedAcceptEvents(laneDir);
    const commits = new Map<string, string[]>();
    for (const event of records.filter(({eventId}) => recorded.has(eventId))) {
        for (const [repositoryId, sha] of declaredCommits(event)) {
            commits.set(repositoryId, [...commits.get(repositoryId) ?? [], sha]);
        }
    }
    return commits;
}

function reasonOf(error: unknown): string {
    const reason: unknown = typeof error === 'object' && error !== null ? Reflect.get(error, 'reason') : undefined;
    return typeof reason === 'string' ? reason : 'ERR_INTERNAL';
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
