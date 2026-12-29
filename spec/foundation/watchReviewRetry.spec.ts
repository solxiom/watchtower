/** Review launch and its one policy-gated retry over a real lane directory. */
import {appendFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {LaneRuntimeContext} from '../../src/contracts/taskRuntime.js';
import type {LaneTaskRunResult} from '../../src/contracts/taskRuntime.js';
import {reviewSessionName} from '../../src/foundation/status/statusBatchEvidence.js';
import type {DispatchPack} from '../../src/foundation/task/watch/dispatch/watchDispatchPack.js';
import type {DispatchLaneBindings} from '../../src/foundation/task/watch/dispatch/watchLaneBindings.js';
import {WatchReviewAutoLauncher} from '../../src/foundation/task/watch/review/WatchReviewAutoLauncher.js';
import {bindingFor, resolverFor, RUNTIME_TARGET} from './effect/support/effectFixtures.js';
import {LANE_ID, durableEvent, makeLaneDir, removeLaneDir} from './coordinatorQueue/support/queueFixtures.js';

const RETRY = new Set(['B1']);

describe('review launch retry', () => {
    let laneDir: string;
    let sessions: string[];
    let launches: number;
    let applied: boolean;
    let sequence: number;
    let handoff: string;
    let launcher: WatchReviewAutoLauncher;
    const context = () => ({
        laneDir, laneId: LANE_ID, runtimeVersion: '0.1.5', runtimeRoot: '/runtime', workspace: '/repo', activeRepositoryId: 'main'
    }) as LaneRuntimeContext;
    const write = (path: string, value: unknown): void => { writeFileSync(join(laneDir, path), JSON.stringify(value), {mode: 0o600}); };
    const route = (osUser: string) => ({schemaVersion: 1, routes: [{batchId: 'B1', endpointId: 'e', osUser, cliAdapterId: 'codex-cli', model: 'm', effort: 'low'}]});
    const record = (type: string, role: string, session: string): string => {
        const event = durableEvent(sequence++, type, {payload: {role, batch: 'B1', session}});
        appendFileSync(join(laneDir, 'state', 'worker-events.jsonl'), `${JSON.stringify(event)}\n`);
        return event.eventId;
    };
    const run = async (retries?: ReadonlySet<string>) => (await launcher.run(context(), true, retries)).map(({status, reason}) => reason ?? status);

    beforeEach(() => {
        laneDir = makeLaneDir();
        sessions = [];
        launches = 0;
        applied = true;
        for (const directory of ['coordinator', 'coordinator/journal', 'state']) mkdirSync(join(laneDir, directory), {recursive: true});
        writeFileSync(join(laneDir, 'coordinator/journal/effect-events.jsonl'), '', {mode: 0o600});
        write('coordinator/worker-routes.json', route('worker'));
        write('coordinator/reviewer-routes.json', route('reviewer'));
        sequence = 0;
        handoff = record('handoff', 'implementer', 's');
        launcher = new WatchReviewAutoLauncher({
            pack: async () => ({batches: new Map([['B1', {primaryRepository: 'main', reviewBrief: 'r.md'}]])}) as unknown as DispatchPack,
            bindings: () => ({tmuxPrefix: 'wt', packRoot: '/pack', checkouts: new Map([['main', '/repo']])}) as unknown as DispatchLaneBindings,
            runtime: {
                actions: () => resolverFor(bindingFor('dispatch-batch')),
                target: () => RUNTIME_TARGET,
                accepts: () => true
            },
            runner: {run: async (invocation) => {
                launches += 1;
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
            sessions: async () => sessions, accepts: () => true
        });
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
            expect(await launcher.run(context(), true, RETRY)).toEqual([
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

    it('may try again after a launch that failed', async () => {
        applied = false;
        expect(await run(RETRY)).toEqual(['WATCH_REVIEW_LAUNCH_FAILED']);
        applied = true;
        expect(await run(RETRY)).toEqual(['launched']);
    });
});
