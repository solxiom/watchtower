/**
 * The installed `wt watch` spends an authorization capsule: `ready-set` names a
 * unique batch, the dispatcher admits it, `EffectExecutor` journals it, and the
 * lane's own staged runtime starts the worker through the packaged tmux leaf.
 *
 * Only two things are substituted, both through `PATH`/`HOME`: `tmux` is the real
 * binary bound to a private socket, and `codex` is a script that records its
 * arguments, so neither the operator's sessions nor a paid agent is reachable.
 * The proofs start from a fixture capsule.
 */
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, readFileSync, realpathSync} from 'node:fs';
import {join} from 'node:path';
import {
    DIST_MANIFEST, TICK_TIMEOUT_MS, authorize, describeInstalledWatch, environment, firstTick, fixture, installed, journal, laneDir, tmux
} from './support/installedDispatchLane.js';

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

describeInstalledWatch('installed wt watch dispatches a preauthorized batch', {
    'ingests a CLI worker append on the staged runtime': ingestsWorkerAppend,
    'refuses with a named reason and keeps the deferral without a capsule': refusesWithoutCapsule,
    'starts one worker, journals it, and never starts a second': dispatchesOnce,
    'never repeats a launch that Ctrl-C interrupted, and releases it once tmux lists no session': survivesCtrlCDuringLaunch
});
