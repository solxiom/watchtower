/**
 * The installed `wt watch` spends an authorization capsule: `ready-set` names a
 * unique batch, the dispatcher admits it, `EffectExecutor` journals it, and the
 * lane's own staged runtime starts the worker through the packaged tmux leaf.
 *
 * Only two things are substituted, both through `PATH`/`HOME`: `tmux` is the real
 * binary bound to a private socket, and `codex` is a script that records its
 * arguments, so neither the operator's sessions nor a paid agent is reachable.
 * The capsule holds fixture reviewer records; no product command creates one.
 */
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {userInfo} from 'node:os';
import {dirname, join} from 'node:path';
import {loadDispatchPack} from '../../src/foundation/task/watch/dispatch/watchDispatchPack.js';
import {FUTURE, MANIFEST_DIGEST} from '../foundation/proposal/support/proposalFixtures.js';
import {makeInitEffectFixture, type InitEffectFixture} from '../foundation/fixtures/initEffectFixture.js';
import {CAPSULE, LANE, ROUTE, ROUTES, dispatchCapsule} from '../foundation/watchDispatch/support/watchDispatchFixture.js';
import {installFreshPrefix, removeInstalledPrefix, type InstalledPrefix} from './support/installedPrefixFixture.js';

const DIST_MANIFEST = join(process.cwd(), 'dist', 'runtime', 'manifest.json');
const TIMEOUT = 600_000;
const TICK_TIMEOUT_MS = 60_000;

interface Tick {
    readonly readySet: {readonly classification: string};
    readonly dispatch: {readonly batchId: string; readonly status: string; readonly reason: string | null; readonly detail: string | null} | null;
    readonly deferred: readonly string[];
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

function journal(): readonly {readonly phase: string; readonly effect: string}[] {
    const path = join(laneDir, 'coordinator', 'journal', 'effect-events.jsonl');
    if (!existsSync(path)) return [];
    return readFileSync(path, 'utf8').split('\n').filter((line) => line.includes('"dispatch-batch"'))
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
    expect([again.dispatch?.status, again.deferred]).toEqual(['already-dispatched', []]);
    expect(journal().length).toBe(3);
    expect(tmux('list-sessions', '-F', '#{session_name}').trim()).toBe('wtdispatch-batch-B1');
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
    expect([again.dispatch?.status, again.dispatch?.reason]).toEqual(['uncertain', 'WATCH_DISPATCH_UNRESOLVED']);
    expect(tmux('list-sessions', '-F', '#{session_name}').trim()).toBe('wtdispatch-batch-B1');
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

    it('refuses with a named reason and keeps the deferral without a capsule', refusesWithoutCapsule, TIMEOUT);
    it('starts one worker, journals it, and never starts a second', dispatchesOnce, TIMEOUT);
    it('never repeats a launch that Ctrl-C interrupted', survivesCtrlCDuringLaunch, TIMEOUT);
});
