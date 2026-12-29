/**
 * One lane a watcher may dispatch from: a real git checkout holding the pack, a
 * real lane directory, and a capsule, routes file, and journal on disk. Only the
 * pinned runtime and its process boundary are substituted.
 */
import {execFileSync} from 'node:child_process';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import type {LaneRuntimeContext, LaneTaskInvocation, LaneTaskRunResult} from '../../../../src/contracts/taskRuntime.js';
import type {JsonObject} from '../../../../src/contracts/types.js';
import type {WorkerRoute} from '../../../../src/contracts/workerRoutes.js';
import {nodeEffectFileSystem, readEffectJournal} from '../../../../src/foundation/effect/index.js';
import {fileDigest} from '../../../../src/foundation/pack/index.js';
import {compileSchemaValidator} from '../../../../src/foundation/task/runtime/laneTaskSchemaValidation.js';
import type {DispatchLaneBindings} from '../../../../src/foundation/task/watch/dispatch/watchLaneBindings.js';
import {UNEVALUATED_READY_GATES, type WatchReadySummary} from '../../../../src/foundation/task/watch/watchMechanicalContracts.js';
import {WatchDispatcher, type WatchDispatcherOptions} from '../../../../src/foundation/task/watch/dispatch/WatchDispatcher.js';
import type {DispatchPack} from '../../../../src/foundation/task/watch/dispatch/watchDispatchPack.js';
import {RUNTIME_TARGET, bindingFor, countingIds, fixedClock, resolverFor, runtimeContext} from '../../effect/support/effectFixtures.js';
import {MANIFEST_DIGEST, NOW, PAST, baseContext, fixtureFor, proposalFor} from '../../proposal/support/proposalFixtures.js';

export const LANE = 'lane-1';
export const CAPSULE = 'coordinator/authorizations/watch-dispatch.json';
export const ROUTES = 'coordinator/worker-routes.json';
export const ROUTE: WorkerRoute = {
    batchId: 'B1', endpointId: 'ep-1', osUser: 'worker', cliAdapterId: 'codex-cli', model: 'gpt-test', effort: 'medium'
};
const SCHEMA = join(process.cwd(), 'runtime-nvb', 'schemas', 'tmuxEffectInput.schema.json');

type Outcome = 'applied' | 'not-applied' | 'cancelled' | 'throws';

/** A capsule as a coordinator would leave it, with fixture reviewer records. */
export function dispatchCapsule(state: Record<string, unknown> = {}, proposal: Record<string, unknown> = {}): unknown {
    const {journalState: _journal, ...context} = baseContext({origin: 'M0-system', decisionClass: 'M0'});
    return {
        schemaVersion: 1, proposal: {...proposalFor(fixtureFor('select-ready-batch')), ...proposal},
        currentState: {
            ...context, now: PAST, journalState: {completedIdempotencyKeys: []}, operatorSession: null, packAuthorSessionId: null, ...state
        }
    };
}

export class LaunchRunner {
    readonly invocations: LaneTaskInvocation[] = [];
    outcome: Outcome = 'applied';

    async run(invocation: LaneTaskInvocation): Promise<LaneTaskRunResult> {
        this.invocations.push(invocation);
        const {actionId, taskId} = bindingFor('dispatch-batch');
        if (this.outcome === 'throws') throw new Error('runner lost');
        if (this.outcome === 'cancelled') return {outcome: 'cancelled', actionId, taskId, runId: null, signal: 'SIGTERM', events: []};
        const applied = this.outcome === 'applied';
        const batchId = String((invocation.input as JsonObject).batchId);
        return {
            outcome: 'completed', actionId, taskId, runId: 'run-1', startedAt: NOW, finishedAt: NOW, events: [],
            result: {applied, changed: applied ? [batchId] : [], unchanged: [], warnings: applied ? [] : ['WORKER_EXITED_DURING_LAUNCH: codex missing']}
        };
    }
}

export class DispatchLane {
    readonly root = mkdtempSync(join(tmpdir(), 'wt-dispatch-'));
    readonly repo = join(this.root, 'repo');
    readonly laneDir = join(this.root, 'lane');
    readonly runner = new LaunchRunner();
    readonly context: LaneRuntimeContext = {...runtimeContext(this.laneDir), laneId: LANE};
    readonly pack: DispatchPack;

    /** Sessions tmux lists; `null` when it does not answer. */
    tmux: readonly string[] | null = null;

    constructor() {
        this.write(join(this.repo, 'src', 'app.ts'), 'export {};\n');
        this.git('init', '-q');
        this.commit('baseline');
        const revision = this.git('rev-parse', 'HEAD').trim();
        this.write(this.packFile('implementation-pack.json'), JSON.stringify({sourceBaselines: {repo: {revision, dirty: false}}}));
        this.write(this.packFile('work/B1.md'), '# B1\n');
        this.commit('pack');
        this.pack = {
            identity: {packSealId: 'seal-1', manifestDigest: MANIFEST_DIGEST},
            batches: new Map(['B1', 'B2'].map((id) => [id, {
                id, title: id, primaryRepository: 'repo', workBrief: `work/${id}.md`, reviewBrief: `review/${id}.md`,
                implementationReasoning: 'R2', reviewReasoning: 'R2', workload: 'small'
            }])),
            claims: ['B1', 'B2'].map((batchId) => ({batchId, repositoryId: 'repo', access: 'write', claimMode: 'exclusive-write', paths: ['src']})),
            artifacts: ['implementation-pack.json', 'work/B1.md'].map((path) => ({
                ref: `repo:${path}`, repository: 'repo', path, sha256: fileDigest(readFileSync(this.packFile(path))),
                bytes: 1, role: 'sealed-file', owningBatchId: null
            }))
        };
        this.writeCapsule();
        this.writeRoutes([ROUTE]);
    }

    remove(): void { rmSync(this.root, {recursive: true, force: true}); }

    packFile(path: string): string { return join(this.repo, 'pack', path); }

    write(path: string, content: string, mode = 0o644): void {
        mkdirSync(this.laneDir, {recursive: true, mode: 0o700});
        mkdirSync(dirname(path), {recursive: true});
        writeFileSync(path, content);
        chmodSync(path, mode);
    }

    commit(message: string): void {
        this.git('add', '-A');
        this.git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', message);
    }

    git(...args: readonly string[]): string {
        return execFileSync('git', args, {cwd: this.repo, encoding: 'utf8'});
    }

    writeRoutes(routes: readonly unknown[], mode?: number): void {
        this.write(join(this.laneDir, ROUTES), JSON.stringify({schemaVersion: 1, routes}), mode);
    }

    writeCapsule(state: Record<string, unknown> = {}, proposal: Record<string, unknown> = {}, mode?: number): void {
        this.write(join(this.laneDir, CAPSULE), JSON.stringify(dispatchCapsule(state, proposal)), mode);
    }

    phases(): readonly string[] {
        return readEffectJournal(this.laneDir, nodeEffectFileSystem).records.map(({payload}) => payload.phase);
    }

    bindings(): DispatchLaneBindings {
        return {
            tmuxPrefix: 'msp', packRepositoryRoot: this.repo, packPath: 'pack', packRoot: join(this.repo, 'pack'),
            checkouts: new Map([['repo', this.repo]])
        };
    }

    dispatcher(overrides: Partial<WatchDispatcherOptions> = {}): WatchDispatcher {
        const schema = compileSchemaValidator(JSON.parse(readFileSync(SCHEMA, 'utf8')) as Record<string, unknown>);
        return new WatchDispatcher({
            pack: async () => this.pack, runner: this.runner, clock: fixedClock(), ids: countingIds(),
            bindings: () => this.bindings(),
            runtime: {
                target: () => RUNTIME_TARGET, actions: () => resolverFor(bindingFor('dispatch-batch')),
                accepts: (_context, parameters) => schema?.validate(parameters) === true
            },
            readySet: {open: async () => () => onlyCandidate('B1')},
            sessions: async () => {
                if (this.tmux === null) throw new Error('Tmux session observation exited with code 1.');
                return this.tmux;
            },
            ...overrides
        });
    }

    dispatch(overrides: Partial<WatchDispatcherOptions> = {}, batchId = 'B1') {
        return this.dispatcher({readySet: {open: async () => () => onlyCandidate(batchId)}, ...overrides}).dispatch(batchId, this.context);
    }
}

export function onlyCandidate(batchId: string): WatchReadySummary {
    return {classification: 'unique', pending: 1, candidateBatchIds: [batchId], inFlight: [], unevaluated: UNEVALUATED_READY_GATES};
}
