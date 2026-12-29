/**
 * One lane a reviewer accepts work in: the dispatch fixture's real checkout and
 * lane directory, a real bare remote, and real worker and effect journals. Only
 * the pinned runtime is substituted: it refuses a request the packaged tasks
 * would refuse, and its `publish-commits` really runs `git push` in the workspace
 * the watcher named.
 */
import {execFileSync} from 'node:child_process';
import {appendFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {TriggerCandidate} from '../../../../src/contracts/coordinatorReplay.js';
import type {LaneTaskInvocation, LaneTaskRunResult} from '../../../../src/contracts/taskRuntime.js';
import type {RepositoryBinding} from '../../../../src/contracts/types.js';
import {nodeEffectFileSystem, readEffectJournal} from '../../../../src/foundation/effect/index.js';
import {fileDigest} from '../../../../src/foundation/pack/index.js';
import {WatchAcceptApplier} from '../../../../src/foundation/task/watch/accept/WatchAcceptApplier.js';
import type {PublicationPolicy} from '../../../../src/foundation/task/watch/accept/nonInteractivePublication.js';
import type {DispatchPack} from '../../../../src/foundation/task/watch/dispatch/watchDispatchPack.js';
import {isPublishCommitsInput, isRecordAcceptanceInput} from '../../../../runtime-nvb/handlers/gitAcceptance/gitAcceptanceTaskContracts.js';
import {RUNTIME_TARGET, countingIds, fixedClock} from '../../effect/support/effectFixtures.js';
import {bindingFor, resolverFor} from '../../gitAcceptance/support/gitAcceptanceFixtures.js';
import {appendPhase, planFor} from '../../coordinatorQueue/support/queueFixtures.js';
import {DispatchLane, LANE} from '../../watchDispatch/support/watchDispatchFixture.js';

export interface AppendedEvent {
    readonly type?: string;
    readonly role?: string;
    readonly batch?: string;
    readonly session?: string;
    readonly commits?: unknown;
}

class GitTaskRunner {
    readonly invocations: LaneTaskInvocation[] = [];
    recordFails = false;

    /** Like the real adapter, it says of a contained run that it ended. */
    async run(invocation: LaneTaskInvocation): Promise<LaneTaskRunResult> {
        return {...this.perform(invocation), ...invocation.contained === true ? {ended: true as const} : {}};
    }

    private perform(invocation: LaneTaskInvocation): LaneTaskRunResult {
        this.invocations.push(invocation);
        const {targetId, sha, ref, remote} = invocation.input as Record<string, string>;
        const publishes = invocation.actionId === 'git.publish-commits';
        const {actionId, taskId} = bindingFor(publishes ? 'publish-commits' : 'record-acceptance');
        if (!(publishes ? isPublishCommitsInput : isRecordAcceptanceInput)(invocation.input)) {
            throw new Error(`the packaged task would refuse this ${actionId} request`);
        }
        try {
            if (!publishes && this.recordFails) throw new Error('record task lost');
            if (publishes) execFileSync('git', ['push', '-q', remote, `${sha}:${ref}`], {cwd: invocation.context.workspace, stdio: 'pipe'});
        } catch (error) {
            return {outcome: 'failed', actionId, taskId, runId: null, reason: 'TASK_RUNTIME_TASK_EXECUTION_FAILED',
                failedTaskId: taskId, exitCode: 1, signal: null, diagnostic: String(error), events: []};
        }
        return {outcome: 'completed', actionId, taskId, runId: 'run-1', startedAt: null, finishedAt: null, events: [],
            result: {applied: true, changed: [targetId], unchanged: [], warnings: []}};
    }

    count(actionId: string): number {
        return this.invocations.filter((invocation) => invocation.actionId === actionId).length;
    }
}

/**
 * The remote is not named `origin`, so a lookup that read this project's own
 * Git configuration instead of the lane's checkout could not pass.
 */
export class AcceptLane {
    readonly lane = new DispatchLane();
    readonly runner = new GitTaskRunner();
    readonly remote = join(this.lane.root, 'remote.git');
    readonly laneDir = this.lane.laneDir;
    readonly context = this.lane.context;
    /** B1 owns `src`, B2 owns `lib`; nobody claims anything else. */
    pack: DispatchPack = {...this.lane.pack, claims: [
        {batchId: 'B1', repositoryId: 'repo', access: 'write', claimMode: 'exclusive-write', paths: ['src']},
        {batchId: 'B2', repositoryId: 'repo', access: 'write', claimMode: 'exclusive-write', paths: ['lib']}
    ]};
    repositories: readonly RepositoryBinding[] = [
        {id: 'repo', role: 'primary', access: 'write', path: this.lane.repo, branch: 'main', worktreeMode: 'dedicated'}
    ];
    publication: PublicationPolicy = {nonInteractive: () => true};
    private readonly ids = countingIds('watch');
    private sequence = 0;

    constructor() {
        this.lane.git('branch', '-M', 'main');
        this.lane.git('init', '-q', '--bare', '--initial-branch=main', this.remote);
        this.lane.git('remote', 'add', 'shared', this.remote);
        this.lane.git('push', '-q', '-u', 'shared', 'main');
        mkdirSync(join(this.laneDir, 'state'), {recursive: true});
        mkdirSync(join(this.laneDir, 'coordinator', 'journal'), {recursive: true});
        writeFileSync(join(this.laneDir, 'coordinator', 'journal', 'coordinator-events.jsonl'), '');
    }

    remove(): void { this.lane.remove(); }

    /** Commits one file on the lane branch and returns the full hash. */
    change(path: string, content = `${path}\n`): string {
        this.lane.write(join(this.lane.repo, path), content);
        this.lane.commit(path);
        return this.lane.git('rev-parse', 'HEAD').trim();
    }

    /** Binds a second repository B1 claims, seals its baseline, and leaves one unlisted change there. */
    addChangedRepository(id: string): void {
        const path = join(this.lane.root, id);
        mkdirSync(join(path, 'src'), {recursive: true});
        const git = (...args: readonly string[]): string => this.lane.git('-C', path, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args);
        git('init', '-q', '--initial-branch=main');
        git('commit', '-q', '--allow-empty', '-m', 'baseline');
        const manifest = this.lane.packFile('implementation-pack.json');
        const {sourceBaselines} = JSON.parse(readFileSync(manifest, 'utf8')) as {sourceBaselines: Record<string, unknown>};
        writeFileSync(manifest, JSON.stringify({sourceBaselines: {...sourceBaselines, [id]: {revision: git('rev-parse', 'HEAD').trim(), dirty: false}}}));
        writeFileSync(join(path, 'src', 'other.ts'), 'export {};\n');
        git('add', '-A');
        git('commit', '-q', '-m', 'change');
        this.repositories = [...this.repositories, {id, role: 'integration', access: 'write', path, branch: 'main', worktreeMode: 'dedicated'}];
        this.pack = {
            ...this.pack,
            claims: [...this.pack.claims, {batchId: 'B1', repositoryId: id, access: 'write', claimMode: 'exclusive-write', paths: ['src']}],
            artifacts: this.pack.artifacts.map((artifact) => artifact.path === 'implementation-pack.json'
                ? {...artifact, sha256: fileDigest(readFileSync(manifest))} : artifact)
        };
    }

    remoteHead(): string {
        return this.lane.git('--git-dir', this.remote, 'rev-parse', 'refs/heads/main').trim();
    }

    append({type = 'accept', role = 'reviewer', batch = 'B1', session = 'review-1', commits}: AppendedEvent): TriggerCandidate {
        const sequence = this.sequence++;
        const event = {
            schemaVersion: 1, eventId: `worker-${sequence}`, type, sequence, at: '2026-08-08T00:00:00.000Z', laneId: LANE,
            producer: 'coordinator-worker-event', correlationId: batch, causationId: null, policyVersion: 'shipping-v1',
            payload: {role, batch, session, ...commits === undefined ? {} : {commits}}
        };
        appendFileSync(join(this.laneDir, 'state', 'worker-events.jsonl'), `${JSON.stringify(event)}\n`);
        return {stream: 'worker', eventId: event.eventId, sequence, eventType: type, correlationId: batch, batchId: batch, at: event.at};
    }

    applier(): WatchAcceptApplier {
        return new WatchAcceptApplier({
            pack: async () => this.pack, runner: this.runner, publication: this.publication, clock: fixedClock(), ids: this.ids,
            bindings: () => ({tmuxPrefix: 'msp', packRepositoryRoot: this.lane.repo, packPath: 'pack'}),
            repositories: () => this.repositories,
            runtime: {
                target: () => RUNTIME_TARGET,
                actions: () => resolverFor(bindingFor('record-acceptance'), bindingFor('publish-commits'))
            }
        });
    }

    apply(candidate: TriggerCandidate) { return this.applier().apply(candidate, this.context); }

    /** Journals a verified launch of a reviewer or implementer of B1. */
    launched(reviews: boolean, session: string, osUser: string): void {
        for (const phase of ['prepared', 'attempted', 'verified'] as const) {
            appendPhase(this.laneDir, {
                ...planFor(session), laneId: LANE, effect: 'dispatch-batch', targetIds: ['B1'], policyVersion: reviews ? 'watch-auto-review-v1' : 'shipping-v1',
                parameters: {session, osUser, cliAdapterId: 'codex-cli', model: 'm', effort: 'low'}
            }, phase, this.journal().length, `${session}-${phase}`);
        }
    }

    /** `effect:phase` of every journaled record, in order. */
    journal(): readonly string[] {
        return readEffectJournal(this.laneDir, nodeEffectFileSystem).records.map(({payload}) => `${payload.effect}:${payload.phase}`);
    }

    coordinatorEvents(): readonly Record<string, unknown>[] {
        const path = join(this.laneDir, 'coordinator', 'journal', 'coordinator-events.jsonl');
        if (!nodeEffectFileSystem.fileExists(path)) return [];
        return readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    }
}

export const VERIFIED_RECORD = ['record-acceptance:prepared', 'record-acceptance:attempted', 'record-acceptance:verified'];
export const VERIFIED_PUSH = ['publish-commits:prepared', 'publish-commits:attempted', 'publish-commits:verified'];
