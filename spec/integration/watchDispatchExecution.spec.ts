/**
 * The installed `wt watch` spends an authorization capsule: `ready-set` names a
 * unique batch, the dispatcher admits it, `EffectExecutor` journals it, and the
 * lane's own staged runtime starts the worker through the packaged tmux leaf.
 *
 * Only two things are substituted, both through `PATH`/`HOME`: `tmux` is the real
 * binary bound to a private socket, and `codex` is a script that records its
 * arguments, so neither the operator's sessions nor a paid agent is reachable.
 * One proof has `wt coordinator dispatch` write the capsule from committed reviewer
 * records; the others start from a fixture capsule.
 */
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync} from 'node:fs';
import {userInfo} from 'node:os';
import {dirname, join} from 'node:path';
import type {AcceptanceSubject} from '../../src/foundation/task/watch/authorize/dispatchAuthorizationContracts.js';
import {loadDispatchPack} from '../../src/foundation/task/watch/dispatch/watchDispatchPack.js';
import {FUTURE, MANIFEST_DIGEST} from '../foundation/proposal/support/proposalFixtures.js';
import {makeInitEffectFixture, type InitEffectFixture} from '../foundation/fixtures/initEffectFixture.js';
import {CAPSULE, LANE, ROUTE, ROUTES, dispatchCapsule} from '../foundation/watchDispatch/support/watchDispatchFixture.js';
import {reviewerDocument} from '../foundation/watchDispatch/support/dispatchAuthorizeFixture.js';
import {installFreshPrefix, removeInstalledPrefix, type InstalledPrefix} from './support/installedPrefixFixture.js';

const DIST_MANIFEST = join(process.cwd(), 'dist', 'runtime', 'manifest.json');
const TIMEOUT = 600_000;
const TICK_TIMEOUT_MS = 60_000;

interface Tick {
    readonly readySet: {readonly classification: string; readonly pending: number; readonly inFlight: readonly string[]};
    readonly accepts: readonly {readonly eventId: string; readonly status: string; readonly reason: string | null; readonly detail: string | null}[];
    readonly dispatch: {readonly batchId: string; readonly status: string; readonly reason: string | null; readonly detail: string | null} | null;
    readonly deferred: readonly string[];
    readonly poll?: {readonly outcome: string; readonly enqueued: number; readonly held: number;
        readonly worker: {readonly scanned: number; readonly cursorAdvancedTo: string | null}};
}

let installed: InstalledPrefix;
let fixture: InitEffectFixture;
let laneDir: string;

async function prepare(): Promise<void> {
    const outcome = await installFreshPrefix(process.cwd());
    if (!outcome.ok || outcome.installed === undefined) throw new Error(outcome.reason ?? 'install failed');
    installed = outcome.installed;
}

function environment(): Record<string, string> {
    return {
        PATH: `${join(fixture.root, 'bin')}:${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: fixture.root, WATCHTOWER_DATA_HOME: fixture.dataHome
    };
}

function initializeLane(): void {
    fixture = makeInitEffectFixture({emptyDataHome: true, runtimeVersion: undefined});
    const bin = join(fixture.root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'tmux'), `#!/bin/sh\nexec /usr/bin/tmux -S '${join(fixture.root, 'tmux.sock')}' "$@"\n`, {mode: 0o755});
    writeFileSync(join(bin, 'codex'), '#!/bin/bash\n{ pwd; printf \'%s\\n\' "$@"; } >>"$HOME/worker-args"\nexec sleep 120\n', {mode: 0o755});
    writeFileSync(join(fixture.root, '.bash_profile'), `export PATH="${bin}:$PATH"\n`);
    const version = (JSON.parse(readFileSync(DIST_MANIFEST, 'utf8')) as {runtimeVersion: string}).runtimeVersion;
    const run = spawnSync(join(installed.prefix, 'bin', 'wt'), ['init', 'dispatch-lane', '--tmux-prefix=wtdispatch',
        '--impl-pack=pack', '--coordinator-routing=routing.json', '--scope=scope.json', `--runtime=${version}`,
        '--json', '--no-color'], {cwd: fixture.controlHome, encoding: 'utf8', timeout: 120_000, env: environment()});
    if (run.status !== 0) throw new Error(`wt init failed: ${run.stderr.slice(0, 600)}`);
    laneDir = realpathSync(join(fixture.controlHome, '.watchtower', 'lanes', 'dispatch-lane'));
}

function removeLane(): void {
    tmux('kill-server');
    fixture.remove();
}

function tmux(...args: readonly string[]): string {
    return spawnSync(join(fixture.root, 'bin', 'tmux'), args, {encoding: 'utf8'}).stdout ?? '';
}

/** Runs `wt watch` until its first tick, then interrupts it as an operator would. */
function firstTick(): Promise<Tick> {
    const child = spawn(join(installed.prefix, 'bin', 'wt'), ['watch', '--lane=dispatch-lane', '--no-color'],
        {cwd: fixture.controlHome, env: environment(), stdio: ['ignore', 'pipe', 'pipe']});
    return new Promise((resolve, reject) => {
        let output = '';
        let tick: Tick | null = null;
        const timer = setTimeout(() => { child.kill('SIGKILL'); }, TICK_TIMEOUT_MS);
        const read = (chunk: Buffer): void => {
            output += chunk.toString('utf8');
            const match = /^WATCH_TICK (\{.*\})$/mu.exec(output);
            if (match === null || tick !== null) return;
            tick = JSON.parse(match[1]) as Tick;
            child.kill('SIGINT');
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.on('close', () => {
            clearTimeout(timer);
            if (tick === null) reject(new Error(`no tick: ${output.slice(0, 1000)}`));
            else resolve(tick);
        });
    });
}

/** Binds the fixture capsule to the lane `wt init` created and the index it activated. */
async function authorize(): Promise<void> {
    const {laneId} = JSON.parse(readFileSync(join(laneDir, 'lane.json'), 'utf8')) as {laneId: string};
    const {indexId} = JSON.parse(readFileSync(
        join(laneDir, 'coordinator', 'index', 'pack', 'current.json'), 'utf8')) as {indexId: string};
    const {identity} = await loadDispatchPack(laneDir, indexId);
    const capsule = JSON.stringify(dispatchCapsule())
        .replaceAll(`"${LANE}"`, JSON.stringify(laneId)).replaceAll('"seal-1"', JSON.stringify(identity.packSealId))
        .replaceAll(MANIFEST_DIGEST, identity.manifestDigest).replaceAll(FUTURE, new Date(Date.now() + 3_600_000).toISOString());
    mkdirSync(dirname(join(laneDir, CAPSULE)), {recursive: true});
    writeFileSync(join(laneDir, CAPSULE), capsule, {mode: 0o600});
    writeFileSync(join(laneDir, ROUTES), JSON.stringify({
        schemaVersion: 1, routes: [{...ROUTE, osUser: userInfo().username}]
    }), {mode: 0o600});
}

function journal(effect = 'dispatch-batch'): readonly {readonly phase: string; readonly effect: string}[] {
    const path = join(laneDir, 'coordinator', 'journal', 'effect-events.jsonl');
    if (!existsSync(path)) return [];
    return readFileSync(path, 'utf8').split('\n').filter((line) => line.includes(`"effect":"${effect}"`))
        .map((line) => (JSON.parse(line) as {payload: {phase: string; effect: string}}).payload);
}

async function refusesWithoutCapsule(): Promise<void> {
    const tick = await firstTick();
    expect(tick.readySet.classification).toBe('unique');
    expect([tick.dispatch?.status, tick.dispatch?.reason]).toEqual(['refused', 'WATCH_DISPATCH_AUTHORIZATION_MISSING']);
    expect(tick.deferred).toEqual(['WATCHER_DISPATCH_DEFERRED']);
    expect(journal()).toEqual([]);
    expect(tmux('list-sessions')).toBe('');
}

async function ingestsWorkerAppend(): Promise<void> {
    const result = spawnSync(join(installed.prefix, 'bin', 'wt'), ['worker', 'event', 'append', '--lane=dispatch-lane',
        '--type=reject', '--role=reviewer', '--batch=B1', '--session=review-1', '--json'],
        {cwd: fixture.controlHome, env: environment(), encoding: 'utf8'});
    expect(result.status).withContext(result.stderr).toBe(0);
    const appended = JSON.parse(result.stdout).data;
    expect(appended).toEqual(jasmine.objectContaining({type: 'reject', sequence: 0}));
    const tick = await firstTick();
    expect(tick.poll).withContext(JSON.stringify(tick)).toEqual(jasmine.objectContaining({outcome: 'ingested', enqueued: 1}));
    expect(tick.poll?.worker.scanned).toBe(1);
    const queue = JSON.parse(readFileSync(join(laneDir, 'coordinator', 'queue.json'), 'utf8'));
    expect(queue.entries[0].trigger).toEqual(jasmine.objectContaining({eventId: appended.eventId, batchId: 'B1', eventType: 'reject'}));

    const version = JSON.parse(readFileSync(DIST_MANIFEST, 'utf8')).runtimeVersion;
    const leaf = join(fixture.dataHome, 'runtimes', version, 'runtime-nvb', 'leaves', 'coordinatorWorkerEvent.sh');
    const env = {...environment(), PATH: `${join(installed.prefix, 'bin')}:${environment().PATH}`};
    const leafResult = spawnSync(leaf, ['--lane=dispatch-lane', '--type=blocked', '--role=reviewer',
        '--batch=B1', '--session=review-2', '--json'], {cwd: fixture.controlHome, env, encoding: 'utf8'});
    expect(leafResult.status).withContext(leafResult.stderr).toBe(0);
    expect(JSON.parse(leafResult.stdout).data).toEqual(jasmine.objectContaining({type: 'blocked', sequence: 1}));
}

async function dispatchesOnce(): Promise<void> {
    await authorize();
    const tick = await firstTick();
    expect(tick.dispatch).withContext(JSON.stringify(tick)).toEqual({
        batchId: 'B1', status: 'dispatched', reason: null, detail: 'tmux session wtdispatch-batch-B1'
    });
    expect(tick.deferred).toEqual([]);
    expect(journal().map(({phase}) => phase)).toEqual(['prepared', 'attempted', 'verified']);
    expect(readFileSync(join(fixture.root, 'worker-args'), 'utf8').trimEnd().split('\n')).toEqual([
        realpathSync(fixture.controlHome), '-m', 'gpt-test', '-c', 'model_reasoning_effort="medium"',
        jasmine.stringMatching(/^Implement Watchtower work batch B1\. .*\/pack\/work-batches\/B1\.md first/u) as unknown as string
    ]);

    const again = await firstTick();
    expect([again.dispatch, again.deferred]).toEqual([null, []]);
    expect(again.readySet).toEqual(jasmine.objectContaining({classification: 'none', pending: 1, inFlight: ['B1']}));
    expect(journal().length).toBe(3);
    expect(tmux('list-sessions', '-F', '#{session_name}').trim()).toBe('wtdispatch-batch-B1');
}

function controlGit(...args: readonly string[]): string {
    const run = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {cwd: fixture.controlHome, encoding: 'utf8'});
    if (run.status !== 0) throw new Error(`git ${args[0]} failed: ${run.stderr}`);
    return run.stdout.trim();
}

function appendAccept(commits: string) {
    const run = spawnSync(join(installed.prefix, 'bin', 'wt'), ['worker', 'event', 'append', '--lane=dispatch-lane', '--type=accept',
        '--role=reviewer', '--batch=B1', '--session=review-1', `--commits=${commits}`, '--json'],
        {cwd: fixture.controlHome, env: environment(), encoding: 'utf8'});
    expect(run.status).withContext(run.stderr).toBe(0);
    return (JSON.parse(run.stdout) as {data: {eventId: string}}).data;
}

/** Dispatch, review, accept: the staged runtime records the acceptance and really pushes to a local bare remote. */
async function acceptsReviewedBatch(): Promise<void> {
    const remote = join(fixture.root, 'remote.git');
    controlGit('init', '-q', '--bare', '--initial-branch=main', remote);
    controlGit('remote', 'add', 'shared', remote);
    controlGit('push', '-q', '-u', 'shared', 'main');
    await authorize();
    expect((await firstTick()).dispatch?.status).toBe('dispatched');
    mkdirSync(join(fixture.controlHome, 'src'), {recursive: true});
    writeFileSync(join(fixture.controlHome, 'src', 'accepted.ts'), 'export {};\n');
    controlGit('add', 'src');
    controlGit('commit', '-qm', 'B1');
    const sha = controlGit('rev-parse', 'HEAD');

    appendAccept(JSON.stringify({nirvana: 'f'.repeat(40)}));
    const held = await firstTick();
    expect([held.poll?.held, held.accepts[0].reason, held.deferred]).withContext(JSON.stringify(held))
        .toEqual([1, 'GIT_COMMIT_NOT_FOUND', ['WATCHER_ACCEPT_DEFERRED']]);
    expect(journal('record-acceptance')).toEqual([]);

    const {eventId} = appendAccept(JSON.stringify({nirvana: sha}));
    const tick = await firstTick();
    expect(tick.accepts.map(({status}) => status)).withContext(JSON.stringify(tick)).toEqual(['superseded', 'accepted']);
    expect([tick.poll?.held, tick.poll?.worker.cursorAdvancedTo, tick.deferred]).toEqual([0, eventId, []]);
    expect(tick.readySet).toEqual(jasmine.objectContaining({classification: 'none', pending: 0, inFlight: []}));
    for (const effect of ['record-acceptance', 'publish-commits']) {
        expect(journal(effect).map(({phase}) => phase)).withContext(effect).toEqual(['prepared', 'attempted', 'verified']);
    }
    expect(controlGit('--git-dir', remote, 'rev-parse', 'refs/heads/main')).toBe(sha);

    expect((await firstTick()).accepts).toEqual([]);
    expect(journal('record-acceptance').length).toBe(3);
}

function dispatchCommand(...args: readonly string[]): {readonly status: number | null; readonly output: string} {
    const run = spawnSync(join(installed.prefix, 'bin', 'wt'), ['coordinator', 'dispatch', ...args, '--lane=dispatch-lane', '--json', '--no-color'],
        {cwd: fixture.controlHome, encoding: 'utf8', timeout: 120_000, env: environment()});
    return {status: run.status, output: `${run.stdout}${run.stderr}`};
}

/** The operator's whole path: read the subjects, commit a review of them, preview, apply, watch. */
async function authorizesThroughTheCommand(): Promise<void> {
    const {subjects} = (JSON.parse(dispatchCommand('subjects').output) as {
        data: {subjects: {index: AcceptanceSubject; projection: AcceptanceSubject}};
    }).data;
    mkdirSync(join(fixture.controlHome, 'acceptance'));
    writeFileSync(join(fixture.controlHome, 'acceptance', 'index.json'), reviewerDocument(subjects.index));
    writeFileSync(join(fixture.controlHome, 'acceptance', 'projection.json'), reviewerDocument(subjects.projection));
    writeFileSync(join(fixture.root, 'routes.json'), JSON.stringify({schemaVersion: 1, routes: [{...ROUTE, osUser: userInfo().username}]}));
    const authorizeArgs = ['authorize', '--batch=B1', '--endpoints=ep-1:pool-1', '--index-acceptance=acceptance/index.json',
        '--projection-acceptance=acceptance/projection.json', `--routes=${join(fixture.root, 'routes.json')}`];

    const uncommitted = dispatchCommand(...authorizeArgs, '--apply');
    expect(uncommitted.status).not.toBe(0);
    expect(uncommitted.output).toContain('DISPATCH_AUTHORIZE_ACCEPTANCE_UNCOMMITTED');
    for (const args of [['add', 'acceptance'], ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'acceptance']]) {
        expect(spawnSync('git', args, {cwd: fixture.controlHome}).status).toBe(0);
    }

    const preview = dispatchCommand(...authorizeArgs, '--dry-run');
    expect(preview.status).withContext(preview.output).toBe(0);
    expect((JSON.parse(preview.output) as {data: {remainingGates: unknown}}).data.remainingGates).toEqual([]);
    expect(existsSync(join(laneDir, CAPSULE))).toBeFalse();
    expect(dispatchCommand(...authorizeArgs, '--apply').status).toBe(0);
    expect([CAPSULE, ROUTES].map((path) => statSync(join(laneDir, path)).mode & 0o777)).toEqual([0o644, 0o644]);
    expect(journal()).toEqual([]);

    const tick = await firstTick();
    expect(tick.dispatch?.status).withContext(JSON.stringify(tick)).toBe('dispatched');
    expect(journal().map(({phase}) => phase)).toEqual(['prepared', 'attempted', 'verified']);
    expect(dispatchCommand(...authorizeArgs, '--apply').output).toContain('DISPATCH_AUTHORIZE_ALREADY_DISPATCHED');
}

/** Ctrl-C reaches the whole foreground process group, so it can also reach a launch in progress. */
async function survivesCtrlCDuringLaunch(): Promise<void> {
    await authorize();
    const child = spawn(join(installed.prefix, 'bin', 'wt'), ['watch', '--lane=dispatch-lane', '--no-color'],
        {cwd: fixture.controlHome, env: environment(), stdio: 'ignore', detached: true});
    const closed = new Promise((resolve) => { child.on('close', resolve); });
    const deadline = Date.now() + TICK_TIMEOUT_MS;
    while (tmux('list-sessions') === '' && Date.now() < deadline) await new Promise((resolve) => { setTimeout(resolve, 100); });
    process.kill(-(child.pid as number), 'SIGINT');
    await closed;

    expect(journal().map(({phase}) => phase)).toEqual(['prepared', 'attempted', 'uncertain']);
    const again = await firstTick();
    expect([again.dispatch?.status, again.dispatch?.reason]).toEqual(['uncertain', 'WATCH_DISPATCH_SESSION_PRESENT']);
    expect(again.deferred).toEqual(['WATCHER_DISPATCH_DEFERRED']);
    expect(tmux('list-sessions', '-F', '#{session_name}').trim()).toBe('wtdispatch-batch-B1');

    // Without its last session the server exits, and a tmux that does not answer proves nothing.
    tmux('kill-session', '-t', '=wtdispatch-batch-B1');
    expect((await firstTick()).dispatch?.reason).toBe('WATCH_DISPATCH_SESSION_UNKNOWN');
    tmux('new-session', '-d', '-s', 'operator');
    const recovered = await firstTick();
    expect([recovered.dispatch?.status, recovered.dispatch?.reason]).toEqual(['refused', 'WATCH_DISPATCH_RECOVERED']);
    expect(recovered.deferred).toEqual(['WATCHER_DISPATCH_DEFERRED']);
    expect(journal().map(({phase}) => phase)).toEqual(['prepared', 'attempted', 'uncertain', 'failed']);
    expect((await firstTick()).dispatch?.reason).toBe('WATCH_DISPATCH_PREVIOUS_ATTEMPT_FAILED');
    expect(tmux('list-sessions', '-F', '#{session_name}').trim()).toBe('operator');
}

describe('installed wt watch dispatches a preauthorized batch', () => {
    if (!existsSync(DIST_MANIFEST) || !existsSync('/usr/bin/tmux')) {
        it('requires nvb dist output and tmux', () => { pending('Run `nvb dist` on a host with tmux before this proof.'); });
        return;
    }

    beforeAll(prepare, TIMEOUT);
    beforeEach(initializeLane, TIMEOUT);
    afterEach(removeLane);
    afterAll(() => { if (installed !== undefined) removeInstalledPrefix(installed); });

    it('ingests a CLI worker append on the staged runtime', ingestsWorkerAppend, TIMEOUT);
    it('refuses with a named reason and keeps the deferral without a capsule', refusesWithoutCapsule, TIMEOUT);
    it('starts one worker, journals it, and never starts a second', dispatchesOnce, TIMEOUT);
    it('records and publishes a reviewer accept appended with the CLI', acceptsReviewedBatch, TIMEOUT);
    it('dispatches what `wt coordinator dispatch` authorized', authorizesThroughTheCommand, TIMEOUT);
    it('never repeats a launch that Ctrl-C interrupted, and releases it once tmux lists no session', survivesCtrlCDuringLaunch, TIMEOUT);
});
