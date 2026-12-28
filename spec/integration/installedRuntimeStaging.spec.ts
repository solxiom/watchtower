/**
 * WATCHTOWER-OP-RUNTIME-01: a global install alone is enough for `wt init`.
 *
 * The data home starts empty and nothing here calls `RuntimeCatalog.stage*`:
 * the runtime and knowledge versions exist only because the installed `wt`
 * published them from its own package during init preflight.
 */
import {spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {installFreshPrefix, removeInstalledPrefix, type InstalledPrefix} from './support/installedPrefixFixture.js';
import {makeInitEffectFixture, type InitEffectFixture} from '../foundation/fixtures/initEffectFixture.js';

const DIST_MANIFEST = join(process.cwd(), 'dist', 'runtime', 'manifest.json');
const TIMEOUT = 600_000;

let installed: InstalledPrefix;
let fixture: InitEffectFixture;
let version: string;

function run(command: string, args: readonly string[]) {
    return spawnSync(command, [...args], {
        cwd: fixture.controlHome, encoding: 'utf8', timeout: 120_000,
        env: {PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: fixture.root, WATCHTOWER_DATA_HOME: fixture.dataHome}
    });
}
const wt = (args: readonly string[]) => run(join(installed.prefix, 'bin', 'wt'), [...args, '--json', '--no-color']);
const init = (runtime: string, ...extra: string[]) => wt(['init', 'staged-lane', '--tmux-prefix=staged', '--impl-pack=pack',
    '--coordinator-routing=routing.json', '--scope=scope.json', `--runtime=${runtime}`, ...extra]);
const runtimeRoot = (): string => join(fixture.dataHome, 'runtimes', version);

async function prepare(): Promise<void> {
    const outcome = await installFreshPrefix(process.cwd());
    if (!outcome.ok || outcome.installed === undefined) throw new Error(outcome.reason ?? 'install failed');
    installed = outcome.installed;
    version = (JSON.parse(readFileSync(DIST_MANIFEST, 'utf8')) as {runtimeVersion: string}).runtimeVersion;
}

function previewsFromEmptyDataHome(): void {
    expect(readdirSync(fixture.dataHome)).toEqual([]);
    const before = fixture.inventory();

    const first = init(version, '--dry-run');
    expect(first.stderr).toBe('');
    expect(first.status).toBe(0);
    expect((JSON.parse(first.stdout) as {data: {runtime: object}}).data.runtime).toEqual({version, root: runtimeRoot()});
    expect(fixture.inventory()).toBe(before);
    expect(readdirSync(join(fixture.dataHome, 'knowledge')).length).toBe(1);

    const staged = statSync(runtimeRoot());
    expect(staged.mode & 0o222).toBe(0);
    expect(init(version, '--dry-run').status).toBe(0);
    expect(statSync(runtimeRoot()).ino).toBe(staged.ino);
}

function appliesPinnedLane(): void {
    const applied = init(version);
    expect(applied.stderr).toBe('');
    expect(applied.status).toBe(0);

    const report = JSON.parse(wt(['version', '--lane=staged-lane']).stdout) as {data: Record<string, unknown>};
    expect(report.data.runtimeVersion).toBe(version);
    expect(report.data.availableRuntimes).toEqual([version]);
    expect((report.data.availableKnowledge as string[]).length).toBe(1);

    const doctor = JSON.parse(wt(['doctor', '--lane=staged-lane']).stdout) as {data: {checks: {id: string; status: string}[]}};
    expect(doctor.data.checks.filter((check) => check.status === 'fail')).toEqual([]);
}

function stagesHandlerClosure(): void {
    expect(init(version, '--dry-run').status).toBe(0);
    // Bare dependencies are not runtime assets; npm's nested and hoisted trees supply them so only staged files are under test.
    symlinkSync(join(installed.packageRoot, 'node_modules'), join(fixture.dataHome, 'node_modules'));
    symlinkSync(join(installed.packageRoot, '..'), join(fixture.root, 'node_modules'));
    const catalogRoot = join(runtimeRoot(), 'runtime-nvb');
    const catalog = JSON.parse(readFileSync(join(catalogRoot, 'task-catalog.json'), 'utf8')) as {handlers: Record<string, {module: string}>};
    const urls = Object.values(catalog.handlers).map((entry) => pathToFileURL(join(catalogRoot, entry.module)).href);
    expect(urls.length).toBeGreaterThan(0);

    const imported = run(process.execPath, ['--input-type=module', '-e',
        'for (const url of process.argv.slice(1)) await import(url);', ...urls]);
    expect(imported.stderr).toBe('');
    expect(imported.status).toBe(0);
}

function refusesUnavailableRuntimes(): void {
    const unknown = init('9.9.9', '--dry-run');
    expect(unknown.status).toBe(4);
    expect(unknown.stderr).toContain('Install a compatible immutable runtime version before init.');

    const asset = join(installed.packageRoot, 'runtime-nvb', 'runtime-nvb.js');
    const original = readFileSync(asset);
    appendFileSync(asset, '// altered\n');
    try {
        const altered = init(version, '--dry-run');
        expect(altered.status).toBe(4);
        expect(altered.stderr).toContain('reinstall Watchtower');
        expect(existsSync(runtimeRoot())).toBeFalse();
    } finally {
        writeFileSync(asset, original);
    }
}

describe('installed wt init stages its packaged runtime', () => {
    if (!existsSync(DIST_MANIFEST)) {
        it('requires nvb dist output', () => { pending('Run `nvb dist` before this proof.'); });
        return;
    }

    beforeAll(prepare, TIMEOUT);
    beforeEach(() => { fixture = makeInitEffectFixture({emptyDataHome: true, runtimeVersion: undefined}); });
    afterEach(() => fixture.remove());
    afterAll(() => { if (installed !== undefined) removeInstalledPrefix(installed); });

    it('passes --dry-run from an empty data home, then reuses the immutable version', previewsFromEmptyDataHome, TIMEOUT);
    it('applies a lane pinned to the staged runtime that reports it and passes doctor', appliesPinnedLane, TIMEOUT);
    it('stages every package file its task handlers import', stagesHandlerClosure, TIMEOUT);
    it('refuses an unpackaged version and altered package bytes without publishing a runtime', refusesUnavailableRuntimes, TIMEOUT);
});
