/** An installed `wt`, a fresh lane, and a private tmux server for the `wt watch` execution proofs. */
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {userInfo} from 'node:os';
import {dirname, join} from 'node:path';
import {loadDispatchPack} from '../../../src/foundation/task/watch/dispatch/watchDispatchPack.js';
import {FUTURE, MANIFEST_DIGEST} from '../../foundation/proposal/support/proposalFixtures.js';
import {makeInitEffectFixture, type InitEffectFixture} from '../../foundation/fixtures/initEffectFixture.js';
import {CAPSULE, LANE, ROUTE, ROUTES, dispatchCapsule} from '../../foundation/watchDispatch/support/watchDispatchFixture.js';
import {installFreshPrefix, removeInstalledPrefix, type InstalledPrefix} from './installedPrefixFixture.js';

export const DIST_MANIFEST = join(process.cwd(), 'dist', 'runtime', 'manifest.json');
export const TIMEOUT = 600_000;
export const TICK_TIMEOUT_MS = 60_000;

export interface Tick {
    readonly readySet: {readonly classification: string; readonly pending: number; readonly inFlight: readonly string[]};
    readonly accepts: readonly {readonly eventId: string; readonly status: string; readonly reason: string | null; readonly detail: string | null}[];
    readonly dispatch: {readonly batchId: string; readonly status: string; readonly reason: string | null; readonly detail: string | null} | null;
    readonly deferred: readonly string[];
    readonly poll?: {readonly outcome: string; readonly enqueued: number; readonly held: number;
        readonly worker: {readonly scanned: number; readonly cursorAdvancedTo: string | null}};
}

export let installed: InstalledPrefix;
export let fixture: InitEffectFixture;
export let laneDir: string;

export async function prepare(): Promise<void> {
    const outcome = await installFreshPrefix(process.cwd());
    if (!outcome.ok || outcome.installed === undefined) throw new Error(outcome.reason ?? 'install failed');
    installed = outcome.installed;
}

export function environment(): Record<string, string> {
    return {
        PATH: `${join(fixture.root, 'bin')}:${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: fixture.root, WATCHTOWER_DATA_HOME: fixture.dataHome
    };
}

export function initializeLane(): void {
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

export function removeLane(): void {
    tmux('kill-server');
    fixture.remove();
}

export function tmux(...args: readonly string[]): string {
    return spawnSync(join(fixture.root, 'bin', 'tmux'), args, {encoding: 'utf8'}).stdout ?? '';
}

/** Runs `wt watch` until its first tick, then interrupts it as an operator would. */
export function firstTick(): Promise<Tick> {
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
export async function authorize(): Promise<void> {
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

export function journal(effect = 'dispatch-batch'): readonly {readonly phase: string; readonly effect: string}[] {
    const path = join(laneDir, 'coordinator', 'journal', 'effect-events.jsonl');
    if (!existsSync(path)) return [];
    return readFileSync(path, 'utf8').split('\n').filter((line) => line.includes(`"effect":"${effect}"`))
        .map((line) => (JSON.parse(line) as {payload: {phase: string; effect: string}}).payload);
}


export function controlGit(...args: readonly string[]): string {
    const run = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {cwd: fixture.controlHome, encoding: 'utf8'});
    if (run.status !== 0) throw new Error(`git ${args[0]} failed: ${run.stderr}`);
    return run.stdout.trim();
}

/** Installs once, and gives each proof a lane and a private tmux server of its own. */
export function describeInstalledWatch(title: string, proofs: Readonly<Record<string, () => Promise<void>>>): void {
    describe(title, () => {
        if (!existsSync(DIST_MANIFEST) || !existsSync('/usr/bin/tmux')) {
            it('requires nvb dist output and tmux', () => { pending('Run `nvb dist` on a host with tmux before this proof.'); });
            return;
        }
        beforeAll(prepare, TIMEOUT);
        beforeEach(initializeLane, TIMEOUT);
        afterEach(removeLane);
        afterAll(() => { if (installed !== undefined) removeInstalledPrefix(installed); });
        for (const [name, proof] of Object.entries(proofs)) it(name, proof, TIMEOUT);
    });
}
