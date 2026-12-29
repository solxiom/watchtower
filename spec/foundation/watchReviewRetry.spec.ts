/** Review launch and its one policy-gated retry over a real lane directory. */
import {appendFileSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {LaneRuntimeContext} from '../../src/contracts/taskRuntime.js';
import type {LaneTaskRunResult} from '../../src/contracts/taskRuntime.js';
import type {JsonObject} from '../../src/contracts/types.js';
import {nodeEffectFileSystem, readEffectJournal} from '../../src/foundation/effect/index.js';
import {reviewSessionName} from '../../src/foundation/observation/index.js';
import type {DispatchPack} from '../../src/foundation/task/watch/dispatch/watchDispatchPack.js';
import type {DispatchLaneBindings} from '../../src/foundation/task/watch/dispatch/watchLaneBindings.js';
import {WatchReviewAutoLauncher} from '../../src/foundation/task/watch/review/WatchReviewAutoLauncher.js';
import {bindingFor, resolverFor, RUNTIME_TARGET} from './effect/support/effectFixtures.js';
import {LANE_ID, appendPhase, durableEvent, makeLaneDir, planFor, removeLaneDir} from './coordinatorQueue/support/queueFixtures.js';

const RETRY = new Set(['B1']);

describe('review launch retry', () => {
    let laneDir: string;
    let sessions: string[];
    let launches: number;
    let applied: boolean;
    let sequence: number;
    let handoff: string;
    let launcher: WatchReviewAutoLauncher;
    let cancelled: boolean;
    let meanwhile: () => void;
    let options: ConstructorParameters<typeof WatchReviewAutoLauncher>[0];
    const context = () => ({
        laneDir, laneId: LANE_ID, runtimeVersion: '0.1.5', runtimeRoot: '/runtime', workspace: '/repo', activeRepositoryId: 'main'
    }) as LaneRuntimeContext;
    const write = (path: string, value: unknown): void => { writeFileSync(join(laneDir, path), JSON.stringify(value), {mode: 0o600}); };
    const route = (osUser: string, endpointId = `e-${osUser}`) => ({schemaVersion: 1, routes: [{batchId: 'B1', endpointId, osUser, cliAdapterId: 'codex-cli', model: 'm', effort: 'low'}]});
    const record = (type: string, role: string, session: string): string => {
        const event = durableEvent(sequence++, type, {payload: {role, batch: 'B1', session}});
        appendFileSync(join(laneDir, 'state', 'worker-events.jsonl'), `${JSON.stringify(event)}\n`);
        return event.eventId;
    };
    /** Journals the verified launch of the implementer. */
    const implemented = (parameters: JsonObject, key = 'implementer'): void => {
        for (const phase of ['prepared', 'attempted', 'verified'] as const) {
            const {nextSequence} = readEffectJournal(laneDir, nodeEffectFileSystem);
            appendPhase(laneDir, {...planFor(key), effect: 'dispatch-batch', targetIds: ['B1'], parameters}, phase, nextSequence, `${key}-${phase}`);
        }
    };
    const run = async (retries?: ReadonlySet<string>) => (await launcher.run(context(), true, () => retries ?? new Set())).map(({status, reason}) => reason ?? status);

    beforeEach(() => {
        laneDir = makeLaneDir();
        sessions = [];
        launches = 0;
        cancelled = false;
        meanwhile = () => undefined;
        applied = true;
        for (const directory of ['coordinator', 'coordinator/journal', 'state']) mkdirSync(join(laneDir, directory), {recursive: true});
        writeFileSync(join(laneDir, 'coordinator/journal/effect-events.jsonl'), '', {mode: 0o600});
        write('coordinator/worker-routes.json', route('worker'));
        write('coordinator/reviewer-routes.json', route('reviewer', 'e'));
        sequence = 0;
        implemented({session: 's', osUser: 'worker', cliAdapterId: 'codex-cli', model: 'm', effort: 'low'});
        handoff = record('handoff', 'implementer', 's');
        options = {
            pack: async () => ({batches: new Map([['B1', {primaryRepository: 'main', reviewBrief: 'r.md'}]])}) as unknown as DispatchPack,
            bindings: () => ({tmuxPrefix: 'wt', packRoot: '/pack', checkouts: new Map([['main', '/repo']])}) as unknown as DispatchLaneBindings,
            runtime: {
                actions: () => resolverFor(bindingFor('dispatch-batch')),
                target: () => RUNTIME_TARGET,
                accepts: () => true
            },
            runner: {run: async (invocation) => {
                launches += 1;
                if (cancelled) return {outcome: 'cancelled', actionId: 'a', taskId: 't', runId: null, signal: 'SIGINT', events: []} as LaneTaskRunResult;
                const binding = bindingFor('dispatch-batch');
                return {
                    outcome: 'completed', actionId: binding.actionId, taskId: binding.taskId, runId: 'run-1',
                    result: applied
                        ? {applied: true, changed: ['B1'], unchanged: [], warnings: []}
                        : {applied: false, changed: [], unchanged: [], warnings: []}
                } as unknown as LaneTaskRunResult;
            }},
            clock: {now: () => new Date('2026-01-01T00:00:00.000Z')},
            ids: {nextEventId: () => `e-${launches}`},
            sessions: async () => { meanwhile(); return sessions; }, accepts: () => true
        };
        launcher = new WatchReviewAutoLauncher(options);
    });
    afterEach(() => { removeLaneDir(laneDir); });

    it('launches once per handoff, and once more only when policy allows', async () => {
        expect(await run()).toEqual(['launched']);
        expect(await run()).toEqual(['WATCH_REVIEW_ALREADY_LAUNCHED']);
        expect(await run(RETRY)).toEqual(['launched']);
        expect(await run(RETRY)).toEqual(['WATCH_REVIEW_ALREADY_LAUNCHED']);
        expect(launches).toBe(2);
    });

    it('never starts a second live reviewer', async () => {
        await run();
        for (const live of [reviewSessionName('wt', 'B1', 'reviewer', handoff), 'wt-review-B1-other']) {
            sessions = [live];
            expect(await launcher.run(context(), true, () => RETRY)).toEqual([
                {batchId: 'B1', status: 'skipped', session: live, reason: 'WATCH_REVIEW_SESSION_LIVE'}
            ]);
        }
        expect(launches).toBe(1);
    });

    it('reviews a new handoff in its own session beside a finished reviewer, and names that one', async () => {
        await run();
        const first = reviewSessionName('wt', 'B1', 'reviewer', handoff);
        for (const stale of [first, 'wt-review-B1-reviewer']) {
            record('reject', 'reviewer', stale);
            const next = record('handoff', 'implementer', 's');
            sessions = [stale, 'wt-review-B1-2-reviewer'];
            const session = reviewSessionName('wt', 'B1', 'reviewer', next);
            expect(session).not.toBe(first);
            expect(await launcher.run(context(), true)).toEqual([
                {batchId: 'B1', status: 'launched', session, reason: 'WATCH_REVIEW_SESSION_STALE', staleSessions: [stale]}
            ]);
        }
        expect(launches).toBe(3);
    });

    it('waits for a reviewer that never answered an earlier handoff', async () => {
        await run();
        sessions = [reviewSessionName('wt', 'B1', 'reviewer', handoff)];
        record('handoff', 'implementer', 's');
        expect(await run()).toEqual(['WATCH_REVIEW_SESSION_LIVE']);
        expect(launches).toBe(1);
    });

    it('covers a handoff that automatic review ignores, and no other', async () => {
        write('coordinator/watch-auto-review.json', {schemaVersion: 1, enabled: false});
        expect(await run()).toEqual([]);
        expect(await run(new Set(['B2']))).toEqual([]);
        expect(await run(RETRY)).toEqual(['launched']);
    });

    it('compares the reviewer with the account that implemented, not with a route that was edited since', async () => {
        write('coordinator/worker-routes.json', route('other'));
        write('coordinator/reviewer-routes.json', route('worker', 'e'));
        expect(await run()).toEqual(['WATCH_REVIEW_SAME_OS_USER']);
        rmSync(join(laneDir, 'coordinator/worker-routes.json'));
        write('coordinator/reviewer-routes.json', route('other', 'e'));
        expect(await run()).toEqual(['launched']);
        expect(launches).toBe(1);
    });

    it('launches no reviewer when nothing says which account implemented', async () => {
        handoff = record('handoff', 'implementer', 'by-hand');
        expect(await run()).toEqual(['WATCH_REVIEW_IMPLEMENTER_UNKNOWN']);
        // An older release journaled no account.
        implemented({}, 'legacy');
        handoff = record('handoff', 'implementer', 's');
        expect(await run(RETRY)).toEqual(['WATCH_REVIEW_IMPLEMENTER_UNKNOWN']);
        expect(launches).toBe(0);
    });

    it('never launches again while the outcome of a launch is unknown, whatever policy says', async () => {
        cancelled = true;
        await run(RETRY);
        cancelled = false;
        for (let turn = 0; turn < 2; turn += 1) expect(await run(RETRY)).toEqual(['WATCH_REVIEW_LAUNCH_UNCERTAIN']);
        launcher = new WatchReviewAutoLauncher(options);
        expect(await run(RETRY)).toEqual(['WATCH_REVIEW_LAUNCH_UNCERTAIN']);
        expect(launches).toBe(1);
    });

    it('counts a verified launch whose own note was lost, whatever the route says now', async () => {
        const forget = () => { rmSync(join(laneDir, 'state', 'review-auto-launch.json'), {force: true}); };
        expect(await run()).toEqual(['launched']);
        for (const account of ['reviewer2', 'reviewer3']) {
            forget();
            write('coordinator/reviewer-routes.json', route(account, `e-${account}`));
            launcher = new WatchReviewAutoLauncher(options);
            expect(await run()).toEqual(['WATCH_REVIEW_ALREADY_LAUNCHED']);
        }
        expect(launches).toBe(1);
        expect(await run(RETRY)).toEqual(['launched']);
        forget();
        expect(await run(RETRY)).toEqual(['WATCH_REVIEW_ALREADY_LAUNCHED']);
        expect(launches).toBe(2);
    });

    it('starts one reviewer when two watchers plan the same launch', async () => {
        const other = new WatchReviewAutoLauncher(options);
        let raced = false;
        const sessionsOf = async () => {
            // The first look of the first watcher: the second one overtakes it completely.
            if (!raced) { raced = true; expect((await other.run(context(), true)).map(({status}) => status)).toEqual(['launched']); }
            return sessions;
        };
        launcher = new WatchReviewAutoLauncher({...options, sessions: sessionsOf});
        expect(await run()).toEqual(['WATCH_REVIEW_ALREADY_LAUNCHED']);
        expect(launches).toBe(1);
    });

    it('asks again under the lane lock for sessions, the retry setting, and the switch', async () => {
        const locked = (change: () => void) => {
            let asked = 0;
            meanwhile = () => { asked += 1; if (asked === 2) change(); };
        };
        locked(() => { sessions = [reviewSessionName('wt', 'B1', 'reviewer', handoff)]; });
        expect(await run()).toEqual(['WATCH_REVIEW_SESSION_LIVE']);
        sessions = [];
        locked(() => { write('coordinator/watch-auto-review.json', {schemaVersion: 1, enabled: false}); });
        expect(await run()).toEqual(['WATCH_REVIEW_DISABLED']);
        write('coordinator/watch-auto-review.json', {schemaVersion: 1, enabled: true});
        locked(() => { write('coordinator/reviewer-routes.json', route('reviewer2')); });
        expect(await run()).toEqual(['WATCH_REVIEW_STATE_CHANGED']);
        meanwhile = () => undefined;
        await run();
        let allowed = RETRY;
        locked(() => { allowed = new Set(); });
        expect((await launcher.run(context(), true, () => allowed)).map(({reason}) => reason)).toEqual(['WATCH_REVIEW_ALREADY_LAUNCHED']);
        expect(launches).toBe(1);
    });

    it('launches no reviewer whose endpoint means something else in this lane', async () => {
        write('coordinator/endpoints.json', {schemaVersion: 1, endpoints: [
            {account: 'a', planModel: 'm', endpointId: 'e', osUser: 'reviewer', cliAdapterId: 'codex-cli', model: 'better', effort: 'low'}
        ]});
        expect(await run()).toEqual(['WATCH_REVIEW_ROUTE_PROFILE_MISMATCH']);
        expect(launches).toBe(0);
    });

    it('keeps the bound of two launches over a restart of the watcher', async () => {
        await run();
        await run(RETRY);
        launcher = new WatchReviewAutoLauncher(options);
        expect(await run(RETRY)).toEqual(['WATCH_REVIEW_ALREADY_LAUNCHED']);
        expect(launches).toBe(2);
    });

    it('launches nothing when the verdict or another route arrives before the lane lock', async () => {
        const changes = [() => { record('accept', 'reviewer', 'r'); }, () => { write('coordinator/reviewer-routes.json', route('worker')); }];
        for (const change of changes) {
            record('handoff', 'implementer', 's');
            let asked = false;
            meanwhile = () => { if (!asked) { asked = true; change(); } };
            expect((await run())[0]).not.toBe('launched');
        }
        expect(launches).toBe(0);
    });

    it('may try again after a launch that failed', async () => {
        applied = false;
        expect(await run(RETRY)).toEqual(['WATCH_REVIEW_LAUNCH_FAILED']);
        applied = true;
        expect(await run(RETRY)).toEqual(['launched']);
    });
});
