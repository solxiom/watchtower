/**
 * The installed `wt watch` records and publishes a reviewer's accept, and dispatches
 * what `wt coordinator dispatch` authorized from committed reviewer records. The
 * substitutions are those of `watchDispatchExecution.spec.ts`.
 */
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {userInfo} from 'node:os';
import {dirname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {AcceptanceSubject} from '../../src/foundation/task/watch/authorize/dispatchAuthorizationContracts.js';
import {CAPSULE, ROUTE, ROUTES} from '../foundation/watchDispatch/support/watchDispatchFixture.js';
import {reviewerDocument} from '../foundation/watchDispatch/support/dispatchAuthorizeFixture.js';
import {
    TICK_TIMEOUT_MS, authorize, controlGit, describeInstalledWatch, environment, firstTick, fixture, installed, journal, laneDir
} from './support/installedDispatchLane.js';

function appendAccept(commits: string) {
    const run = spawnSync(join(installed.prefix, 'bin', 'wt'), ['worker', 'event', 'append', '--lane=dispatch-lane', '--type=accept',
        '--role=reviewer', '--batch=B1', '--session=review-1', `--commits=${commits}`, '--json'],
        {cwd: fixture.controlHome, env: environment(), encoding: 'utf8'});
    expect(run.status).withContext(run.stderr).toBe(0);
    return (JSON.parse(run.stdout) as {data: {eventId: string}}).data;
}

/** The worker's commit for the dispatched B1, on a branch that tracks a local bare remote. */
async function reviewableBatch(): Promise<{readonly remote: string; readonly sha: string}> {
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
    return {remote, sha: controlGit('rev-parse', 'HEAD')};
}

/** Dispatch, review, accept: the staged runtime records the acceptance and really pushes to a local bare remote. */
async function acceptsReviewedBatch(): Promise<void> {
    const {remote, sha} = await reviewableBatch();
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

/** The hook hangs, and its helper left the session of the push. Interrupting the watcher ends both; the next watcher publishes. */
async function endsPushWithTheWatcher(): Promise<void> {
    const {remote, sha} = await reviewableBatch();
    const hook = join(fixture.controlHome, '.git', 'hooks', 'pre-push');
    const [pids, escaped] = [join(fixture.root, 'push-pids'), join(fixture.root, 'escaped')];
    mkdirSync(dirname(hook), {recursive: true});
    writeFileSync(hook, `#!/bin/sh\n(setsid sh -c 'echo $$ >> ${pids}; sleep 6; touch ${escaped}' </dev/null >/dev/null 2>&1 &)\necho $$ >> ${pids}\nsleep 60\n`, {mode: 0o755});
    appendAccept(JSON.stringify({nirvana: sha}));
    const watcher = spawn(join(installed.prefix, 'bin', 'wt'), ['watch', '--lane=dispatch-lane', '--no-color'],
        {cwd: fixture.controlHome, env: environment(), stdio: 'ignore'});
    const closed = new Promise((resolve) => { watcher.on('close', resolve); });
    const started = () => existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n') : [];
    for (const until = Date.now() + TICK_TIMEOUT_MS; started().length < 2 && Date.now() < until;) await delay(50);
    expect(started().length).toBe(2);
    watcher.kill('SIGINT');
    await closed;
    for (const pid of started()) expect(existsSync(`/proc/${pid}`)).withContext(pid).toBeFalse();
    await delay(6_500);
    expect(existsSync(escaped)).toBeFalse();

    rmSync(hook);
    const tick = await firstTick();
    expect(tick.accepts.map(({status}) => status)).withContext(JSON.stringify(tick)).toEqual(['accepted']);
    expect(controlGit('--git-dir', remote, 'rev-parse', 'refs/heads/main')).toBe(sha);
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

describeInstalledWatch('installed wt watch accepts and authorizes', {
    'records and publishes a reviewer accept appended with the CLI': acceptsReviewedBatch,
    'ends a push and everything it started when it is interrupted, and publishes later': endsPushWithTheWatcher,
    'dispatches what `wt coordinator dispatch` authorized': authorizesThroughTheCommand
});
