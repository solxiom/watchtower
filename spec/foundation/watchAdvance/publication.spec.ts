/** A push that would have to ask someone fails, is named, and never holds the pass. */
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {LaneTaskInvocation, LaneTaskRunResult} from '../../../src/contracts/taskRuntime.js';
import {NirvanaProcessInvoker} from '../../../src/foundation/runtime/leaf/NirvanaProcessInvoker.js';
import {publicationRunner} from '../../../src/foundation/task/watch/accept/nonInteractivePublication.js';
import {acceptReport} from '../../../src/foundation/task/watch/accept/watchAcceptContracts.js';
import {PublicationWatch} from '../../../src/foundation/task/watch/advance/PublicationWatch.js';
import {runtimeContext} from '../effect/support/effectFixtures.js';
import {AdvanceLane} from './support/advanceLane.js';

const failed = (diagnostic: string): LaneTaskRunResult => ({
    outcome: 'failed', actionId: 'git.publish-commits', taskId: 't', runId: null, reason: 'TASK_RUNTIME_TASK_EXECUTION_FAILED',
    failedTaskId: null, exitCode: 1, signal: null, diagnostic, events: []
});
const push = (): LaneTaskInvocation => ({actionId: 'git.publish-commits', context: {...runtimeContext('/lane'), activeRepositoryId: 'repo'}, input: {}});

describe('non-interactive publication', () => {
    it('gives only the push the agent socket, a time limit, and no terminal', async () => {
        const seen: LaneTaskInvocation[] = [];
        const runner = publicationRunner({run: async (invocation) => { seen.push(invocation); return failed('GIT_PUBLISH_CREDENTIALS_REQUIRED'); }},
            {nonInteractive: () => true, sshAuthSock: '/run/agent'});
        await runner.run(push());
        await runner.run({...push(), actionId: 'effect.dispatch-batch'});
        expect(seen.map(({context, withoutTerminal, contained, cancellation}) => [context.baseEnvironment.sshAuthSock, withoutTerminal, contained, cancellation !== undefined]))
            .toEqual([['/run/agent', true, true, true], [undefined, undefined, undefined, false]]);
        expect(runner.cause('repo')).toBe('WATCH_PUBLISH_INTERACTIVE_BLOCKED');
    });

    it('names a push that ran out of time', async () => {
        const runner = publicationRunner({run: async ({cancellation}) => {
            await new Promise((resolve) => cancellation?.addEventListener('abort', resolve));
            return {outcome: 'cancelled', actionId: 'git.publish-commits', taskId: 't', runId: null, signal: 'SIGTERM', events: []};
        }}, {nonInteractive: () => true, timeLimitMs: 5});
        await runner.run(push());
        expect(runner.cause('repo')).toBe('WATCH_PUBLISH_TIMED_OUT');
    });

    it('starts a child that has no controlling terminal', async () => {
        const cwd = mkdtempSync(join(tmpdir(), 'wt-tty-'));
        try {
            const lines: string[] = [];
            await new NirvanaProcessInvoker().invoke({
                executable: '/bin/sh', args: ['-c', 'ps -o tty=,sid= -p $$; echo "pid $$"'], cwd, environment: {PATH: process.env.PATH ?? ''},
                killSignal: 'SIGTERM', withoutTerminal: true, onStdoutLine: (line) => { lines.push(line); }
            });
            const [terminal, session] = lines[0].split(/\s+/u);
            expect([terminal, `pid ${session}`]).toEqual(['?', lines[1]]);
        } finally {
            rmSync(cwd, {recursive: true});
        }
    });

    it('keeps the timers of the watcher running while a push hangs, and ends it at the limit', async () => {
        let beats = 0;
        const heartbeat = setInterval(() => { beats += 1; }, 10);
        const started = Date.now();
        try {
            await new NirvanaProcessInvoker().invoke({
                executable: '/bin/sleep', args: ['20'], cwd: tmpdir(), environment: {PATH: process.env.PATH ?? ''},
                killSignal: 'SIGTERM', withoutTerminal: true, cancellation: AbortSignal.timeout(300)
            }).catch(() => undefined);
        } finally {
            clearInterval(heartbeat);
        }
        expect(beats).toBeGreaterThan(5);
        expect(Date.now() - started).toBeLessThan(10_000);
    });

    it('needs a person at once for a credential, and after two passes for anything else', () => {
        const watch = new PublicationWatch();
        const pending = (reason: string) => [acceptReport({eventId: 'e', batchId: 'B1'}, 'publication-pending', reason, `repo@x: ${reason}`)];
        expect(watch.observe(pending('GIT_PUSH_PARTIAL'))?.codes).toEqual([]);
        expect(watch.observe(pending('WATCH_PUBLISH_INTERACTIVE_BLOCKED'))?.codes).toEqual(['WATCH_PUBLISH_INTERACTIVE_BLOCKED']);
        expect(watch.observe(pending('GIT_PUSH_PARTIAL'))?.codes).toEqual(['LIFECYCLE_ADVANCE_PUBLISH_STUCK']);
        expect(watch.observe([])).toBeNull();
    });

    it('reports a failing push also on a lane that does not advance, and still starts the next batch on one that does', async () => {
        const lane = new AdvanceLane();
        try {
            lane.accept.lane.git('remote', 'set-url', 'shared', join(lane.accept.lane.root, 'gone.git'));
            lane.acceptFirst();
            lane.settings = {};
            const off = await lane.run();
            expect([off.advance?.outcome, off.advance?.publication?.status, off.advance?.publication?.passes]).toEqual(['off', 'publication-pending', 1]);
            lane.settings = {WATCH_LANE_AUTO_ADVANCE: 'on'};
            expect((await lane.run()).dispatch?.status).toBe('dispatched');
            const stuck = await lane.run();
            expect([stuck.accepts[0].status, stuck.advance?.codes]).toEqual(['publication-escalated', ['LIFECYCLE_ADVANCE_PUBLISH_STUCK']]);
        } finally {
            lane.remove();
        }
    });
});
