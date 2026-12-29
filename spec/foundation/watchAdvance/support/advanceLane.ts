/**
 * A lane whose batch B1 is in review and whose B2 depends on it: real Git, lane
 * files, journals, applier, authorizer, and dispatcher. Only the pinned runtime's
 * process boundary is substituted.
 */
import {existsSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {LaneTaskInvocation, LaneTaskRunResult} from '../../../../src/contracts/taskRuntime.js';
import type {JsonValue} from '../../../../src/contracts/types.js';
import {parseLaneAdvanceConfig} from '../../../../src/foundation/parsing/index.js';
import {AdvancePreparation} from '../../../../src/foundation/task/watch/advance/AdvancePreparation.js';
import {readAdvancePause} from '../../../../src/foundation/task/watch/advance/advancePause.js';
import {launchHold} from '../../../../src/foundation/task/watch/advance/launchHold.js';
import {UnpublishedAccepts} from '../../../../src/foundation/task/watch/accept/unpublishedAccepts.js';
import {LaneAdvanceStage} from '../../../../src/foundation/task/watch/advance/LaneAdvanceStage.js';
import {WatchDispatchAuthorizer} from '../../../../src/foundation/task/watch/authorize/WatchDispatchAuthorizer.js';
import type {DispatchPack} from '../../../../src/foundation/task/watch/dispatch/watchDispatchPack.js';
import {readDispatchPhase} from '../../../../src/foundation/task/watch/dispatch/watchDispatchState.js';
import {ForegroundWatchMechanicalCycle} from '../../../../src/foundation/task/watch/ForegroundWatchMechanicalCycle.js';
import type {ObservedPass} from '../../../../src/foundation/task/watch/observe/watchObserveContracts.js';
import {verifiedAcceptedTargets} from '../../../../src/foundation/task/watch/watchJournalReaders.js';
import {summarizeReadySet, type PackGraph} from '../../../../src/foundation/task/watch/WatchReadySetProjection.js';
import {fileDigest} from '../../../../src/foundation/pack/index.js';
import {isPollTriggersInput} from '../../../../runtime-nvb/handlers/coordinatorWatch/coordinatorWatchTaskContracts.js';
import {runPollTriggers} from '../../../../runtime-nvb/handlers/coordinatorWatch/pollTriggersScan.js';
import {appendPhase, countingIds, fixedClock, planFor} from '../../coordinatorQueue/support/queueFixtures.js';
import {NOW} from '../../proposal/support/proposalFixtures.js';
import {AcceptLane} from '../../watchAccept/support/watchAcceptFixture.js';
import {reviewerDocument} from '../../watchDispatch/support/dispatchAuthorizeFixture.js';
import {CAPSULE, LANE, ROUTES} from '../../watchDispatch/support/watchDispatchFixture.js';

export const POLICY = 'coordinator/lane.dispatch-policy.json';
export const REVIEWERS = 'coordinator/reviewer-routes.json';
export const ON = {WATCH_LANE_AUTO_ADVANCE: 'on'};

const PLAN = `# Plan

## Implementer routing

| Batch | R floor | Default implementer | Model / route |
|-------|---------|---------------------|---------------|
| \`B1\` | R2 | \`impl-a\` | Codex Luna **medium** |
| \`B2\` | R2 | \`impl-a\` | Codex Luna **medium** |

## Reviewer routing (always Codex)

| Batch | Reviewer account | Model / effort |
|-------|------------------|----------------|
| \`B2\` | \`review\` | Luna **medium** |
`;
const profile = {cliAdapterId: 'codex-cli', model: 'gpt-test', effort: 'medium'};

export class AdvanceLane {
    readonly accept = new AcceptLane();
    readonly laneDir = this.accept.laneDir;
    readonly passes: ObservedPass[] = [];
    settings: Record<string, string> = ON;
    pack: DispatchPack;
    /** Runs between the preview of an authorization and the plan made under the lane lock. */
    afterAuthorize: () => void = () => undefined;
    /** Runs before the policy and the acceptance records are read. */
    beforeAuthorize: () => void = () => undefined;
    /** Runs between the dispatcher's first check and its lane lock. */
    duringDispatch: () => void = () => undefined;
    /** Runs after the dispatcher read the route and before its lane lock. */
    bindingsRead: () => void = () => undefined;
    private readonly stage: LaneAdvanceStage;

    constructor() {
        const {lane} = this.accept;
        lane.write(lane.packFile('work/B2.md'), '# B2\n');
        lane.commit('B2 brief');
        this.pack = this.accept.pack = {...this.accept.pack, artifacts: [...this.accept.pack.artifacts, {
            ref: 'repo:work/B2.md', repository: 'repo', path: 'work/B2.md', sha256: fileDigest(readFileSync(lane.packFile('work/B2.md'))),
            bytes: 1, role: 'sealed-file', owningBatchId: null
        }]};
        rmSync(dirname(join(this.laneDir, CAPSULE)), {recursive: true});
        rmSync(join(this.laneDir, ROUTES));
        const {index, projection} = this.authorizer().subjects();
        lane.write(join(lane.repo, 'acceptance/index.json'), reviewerDocument(index));
        lane.write(join(lane.repo, 'acceptance/projection.json'), reviewerDocument(projection));
        lane.commit('acceptance');
        lane.git('push', '-q', 'shared', 'main');
        this.write(POLICY, this.policy());
        this.write('model-plan.md', PLAN);
        this.write('coordinator/endpoints.json', {schemaVersion: 1, endpoints: [
            {endpointId: 'ep-1', account: 'impl-a', planModel: 'Codex Luna medium', osUser: 'worker', ...profile},
            {endpointId: 'ep-r1', account: 'review', planModel: 'Luna medium', osUser: 'worker', ...profile},
            {endpointId: 'ep-r2', account: 'review', planModel: 'Luna medium', osUser: 'reviewer', ...profile}
        ]});
        this.phases('B1', ['prepared', 'attempted', 'verified']);
        this.stage = this.advance();
    }

    remove(): void { this.accept.remove(); }

    policy(overrides: Record<string, unknown> = {}) {
        return {
            schemaVersion: 1, indexAcceptancePath: 'acceptance/index.json', projectionAcceptancePath: 'acceptance/projection.json',
            endpoints: [{endpointId: 'ep-1', capacityPoolId: 'pool-1'}], expiresInHours: 24, ...overrides
        };
    }

    write(path: string, value: unknown): void {
        this.accept.lane.write(join(this.laneDir, path), typeof value === 'string' ? value : JSON.stringify(value));
    }

    read(path: string): string | null {
        return existsSync(join(this.laneDir, path)) ? readFileSync(join(this.laneDir, path), 'utf8') : null;
    }

    routed(path: string): readonly string[] {
        const text = this.read(path);
        return text === null ? [] : (JSON.parse(text) as {routes: {batchId: string; osUser: string}[]}).routes.map(({batchId, osUser}) => `${batchId}:${osUser}`);
    }

    authorizes(): string | null {
        const text = this.read(CAPSULE);
        return text === null ? null : (JSON.parse(text) as {proposal: {body: {batchId: string}}}).proposal.body.batchId;
    }

    /** Journals a launch of one batch through the accepted effect writer. */
    phases(
        batchId: string, phases: readonly ('prepared' | 'attempted' | 'verified' | 'failed')[], effect: 'dispatch-batch' | 'record-acceptance' = 'dispatch-batch'
    ): void {
        const plan = {...planFor(`${effect}-${batchId}`), laneId: LANE, effect, targetIds: [batchId]};
        const from = this.accept.journal().length;
        phases.forEach((phase, index) => { appendPhase(this.laneDir, plan, phase, from + index, `${effect}-${batchId}-${index}`); });
    }

    /** A reviewer accepts B1 with one real commit. */
    acceptFirst(): void {
        this.accept.append({commits: {repo: this.accept.change('src/one.ts')}});
    }

    advance(apply = true): LaneAdvanceStage {
        const bindings = {packRepositoryRoot: this.accept.lane.repo};
        const unpublished = new UnpublishedAccepts(this.laneDir, () => [{id: 'repo', path: this.accept.lane.repo, branch: 'main'}]);
        return new LaneAdvanceStage({
            config: () => parseLaneAdvanceConfig(this.settings), pause: () => readAdvancePause(this.laneDir),
            hasAcceptedBatch: () => verifiedAcceptedTargets(this.laneDir).size > 0, phase: (batchId) => readDispatchPhase(this.laneDir, batchId),
            unpublished: () => unpublished.read(),
            preparation: new AdvancePreparation({
                laneDir: this.laneDir, apply, pause: () => readAdvancePause(this.laneDir),
                config: () => parseLaneAdvanceConfig(this.settings), readySet: this.readiness,
                packRepositoryRoot: () => bindings.packRepositoryRoot, authorizer: async () => { this.beforeAuthorize(); return this.authorizer(); },
                drift: async () => this.drift
            })
        });
    }

    drift: string | null = null;

    dependencies: PackGraph['dependencies'] = [{batchId: 'B2', dependsOnBatchId: 'B1'}];

    /** Adds B3, already running, and B4, which waits for it. */
    addSecondLine(): void {
        const batch = this.pack.batches.get('B1');
        if (batch === undefined) throw new Error('The fixture has no B1.');
        this.pack = this.accept.pack = {
            ...this.pack, batches: new Map([...this.pack.batches, ...['B3', 'B4'].map((id) => [id, {...batch, id, title: id}] as const)]),
            claims: [...this.pack.claims, ...['B3', 'B4'].map((batchId) => ({...this.pack.claims[0], batchId}))]
        };
        this.dependencies = [...this.dependencies, {batchId: 'B4', dependsOnBatchId: 'B3'}];
        this.phases('B3', ['prepared', 'attempted', 'verified']);
    }

    /** What another process journals when it records the acceptance of a batch. */
    acceptElsewhere(batchId: string): void {
        this.phases(batchId, ['prepared', 'attempted', 'verified'], 'record-acceptance');
    }

    async run() {
        return await new ForegroundWatchMechanicalCycle({
            context: () => this.accept.context, packRevision: async () => 'seal-1', runner: {run: packagedScan}, acceptor: this.accept.applier(),
            readySet: {project: async () => this.ready()}, clock: fixedClock(), ids: countingIds('watch'), advance: this.stage,
            dispatcher: this.accept.lane.dispatcher({
                bindings: () => { this.bindingsRead(); return this.accept.lane.bindings(); },
                readySet: this.readiness, pack: async () => { this.duringDispatch(); return this.pack; },
                hold: () => launchHold({config: () => parseLaneAdvanceConfig(this.settings), pause: () => readAdvancePause(this.laneDir)})
            }),
            observer: {afterPass: (pass) => { this.passes.push(pass); return null; }}
        }).run(new AbortController().signal);
    }

    private readonly readiness = {open: async () => () => this.ready()};

    ready() {
        return summarizeReadySet({
            batchIndex: [...this.pack.batches.values()] as unknown as PackGraph['batchIndex'],
            dependencies: this.dependencies, repositoryClaims: this.pack.claims
        }, {laneId: LANE, laneDir: this.laneDir});
    }

    private authorizer(): WatchDispatchAuthorizer {
        return new WatchDispatchAuthorizer({
            context: this.accept.context, indexId: 'index-1', pack: this.pack, policyVersion: () => 'shipping-v1',
            checkouts: () => new Map([['repo', this.accept.lane.repo]]), clock: {now: () => new Date(NOW)},
            remainingGates: async () => { this.afterAuthorize(); return []; }
        });
    }
}

async function packagedScan(invocation: LaneTaskInvocation): Promise<LaneTaskRunResult> {
    const input: unknown = invocation.input;
    if (!isPollTriggersInput(input)) throw new Error('the packaged task would refuse this input');
    return {
        outcome: 'completed', actionId: invocation.actionId, taskId: 'wt:coordinator:poll-triggers', runId: 'run-1',
        startedAt: null, finishedAt: null, events: [], result: JSON.parse(JSON.stringify(runPollTriggers(input))) as JsonValue
    };
}

export function writePause(lane: AdvanceLane, text = '{"paused":true,"reason":"lunch","at":"2026-08-08T00:00:00Z"}'): void {
    lane.write('state/lane-advance-pause.json', text);
}

export function clearPause(lane: AdvanceLane): void {
    writeFileSync(join(lane.laneDir, 'state', 'lane-advance-pause.json'), '{"paused":false}');
}
