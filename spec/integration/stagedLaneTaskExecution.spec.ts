/**
 * WATCHTOWER-RT-NVB-EXEC-02: a lane's packaged tasks run from its own staged
 * immutable runtime, not only from the installed package tree RT-08 proved.
 *
 * The lane is created by the installed `wt init` into an empty data home, so the
 * runtime root is the one an operator gets: sealed, and without `node_modules`.
 * Every ambient place a bare import or an `nvb` lookup could reach (the control
 * home, its parent, and `PATH`) is stocked with packages that abort the process.
 */
import {spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, readFileSync, readdirSync, realpathSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {
    installFreshPrefix, poisonProject, removeInstalledPrefix, runInstalledProbe, type InstalledPrefix
} from './support/installedPrefixFixture.js';
import {makeInitEffectFixture, type InitEffectFixture} from '../foundation/fixtures/initEffectFixture.js';

const DIST_MANIFEST = join(process.cwd(), 'dist', 'runtime', 'manifest.json');
const PROBE = join(process.cwd(), 'spec', 'integration', 'support', 'stagedLaneTaskProbe.mjs');
const TIMEOUT = 600_000;

interface TaskRun {
    readonly outcome: string;
    readonly result?: Record<string, unknown>;
}

interface Observation {
    readonly runtimeRoot: string;
    readonly runs: Record<string, TaskRun>;
}

let installed: InstalledPrefix;
let fixture: InitEffectFixture;
let laneDir: string;

async function prepare(): Promise<void> {
    const outcome = await installFreshPrefix(process.cwd());
    if (!outcome.ok || outcome.installed === undefined) throw new Error(outcome.reason ?? 'install failed');
    installed = outcome.installed;
}

function initializeLane(): void {
    fixture = makeInitEffectFixture({emptyDataHome: true, runtimeVersion: undefined});
    const version = (JSON.parse(readFileSync(DIST_MANIFEST, 'utf8')) as {runtimeVersion: string}).runtimeVersion;
    const run = spawnSync(join(installed.prefix, 'bin', 'wt'), ['init', 'staged-lane', '--tmux-prefix=staged',
        '--impl-pack=pack', '--coordinator-routing=routing.json', '--scope=scope.json', `--runtime=${version}`,
        '--json', '--no-color'], {
        cwd: fixture.controlHome, encoding: 'utf8', timeout: 120_000,
        env: {PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: fixture.root, WATCHTOWER_DATA_HOME: fixture.dataHome}
    });
    if (run.status !== 0) throw new Error(`wt init failed: ${run.stderr.slice(0, 600)}`);
    laneDir = realpathSync(join(fixture.controlHome, '.watchtower', 'lanes', 'staged-lane'));
    poisonProject(fixture.root);
    poisonProject(fixture.controlHome);
}

function runActions(...actionIds: readonly string[]): Observation {
    const run = runInstalledProbe(installed, PROBE, [installed.packageRoot, laneDir, ...actionIds],
        {WATCHTOWER_DATA_HOME: fixture.dataHome});
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    return JSON.parse(run.stdout) as Observation;
}

function appendHandoff(): void {
    const lane = JSON.parse(readFileSync(join(laneDir, 'lane.json'), 'utf8')) as {laneId: string};
    appendFileSync(join(laneDir, 'coordinator', 'journal', 'coordinator-events.jsonl'), `${JSON.stringify({
        schemaVersion: 1, eventId: 'event-0', type: 'handoff', sequence: 0, at: '2026-08-08T00:00:00.000Z',
        laneId: lane.laneId, producer: 'watchtower-watcher', correlationId: 'correlation-0', causationId: null,
        policyVersion: 'policy-1', payload: {}
    })}\n`);
}

/** The worker journal does not exist until its first event, so this append also creates it. */
function appendWorkerReject(): void {
    const lane = JSON.parse(readFileSync(join(laneDir, 'lane.json'), 'utf8')) as {laneId: string};
    appendFileSync(join(laneDir, 'state', 'worker-events.jsonl'), `${JSON.stringify({
        schemaVersion: 1, eventId: 'worker-0', type: 'reject', sequence: 0, at: '2026-08-08T00:01:00.000Z',
        laneId: lane.laneId, producer: 'reviewer-1', correlationId: 'worker-correlation-0', causationId: null,
        policyVersion: 'policy-1', payload: {role: 'reviewer', batch: 'MSP-01', session: 'review-1'}
    })}\n`);
}

function runsSmoke(): void {
    const observed = runActions('runtime.smoke');
    expect(observed.runtimeRoot.startsWith(realpathSync(fixture.dataHome))).toBeTrue();
    expect(readdirSync(observed.runtimeRoot, {recursive: true, encoding: 'utf8'})
        .filter((name) => name.includes('node_modules'))).toEqual([]);
    expect(observed.runs['runtime.smoke']).toEqual(jasmine.objectContaining({
        outcome: 'completed', result: {schemaVersion: 1, ok: true, operation: 'runtime-smoke'}
    }));
}

function pollsTriggers(): void {
    appendHandoff();
    appendWorkerReject();
    const before = fixture.inventory();
    const run = runActions('coordinator.poll-triggers').runs['coordinator.poll-triggers'];
    expect(run.outcome).withContext(JSON.stringify(run)).toBe('completed');
    expect(run.result?.ok).toBeTrue();
    expect((run.result?.candidates as {stream: string; eventId: string; eventType: string; batchId: string | null}[])
        .map(({stream, eventId, eventType, batchId}) => ({stream, eventId, eventType, batchId}))).toEqual([
        {stream: 'coordinator', eventId: 'event-0', eventType: 'handoff', batchId: null},
        {stream: 'worker', eventId: 'worker-0', eventType: 'reject', batchId: 'MSP-01'}
    ]);
    expect(fixture.inventory()).toBe(before);
}

describe('lane tasks execute from the staged immutable runtime', () => {
    if (!existsSync(DIST_MANIFEST)) {
        it('requires nvb dist output', () => { pending('Run `nvb dist` before this proof.'); });
        return;
    }

    beforeAll(prepare, TIMEOUT);
    beforeEach(initializeLane, TIMEOUT);
    afterEach(() => fixture.remove());
    afterAll(() => { if (installed !== undefined) removeInstalledPrefix(installed); });

    it('completes runtime.smoke with no node_modules in the runtime root', runsSmoke, TIMEOUT);
    it('completes coordinator.poll-triggers over both lane journals without writing', pollsTriggers, TIMEOUT);
});
