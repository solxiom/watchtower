/** Only the effect journal says whether an earlier push may still run, so no crash or lost note starts a second one. */
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {ProcessContainmentError, type LaneTaskInvocation, type LaneTaskRunResult} from '../../../src/contracts/taskRuntime.js';
import {ContainedRun} from '../../../src/foundation/runtime/leaf/ContainedRun.js';
import {NirvanaProcessInvoker} from '../../../src/foundation/runtime/leaf/NirvanaProcessInvoker.js';
import {effectJournalPath} from '../../../src/foundation/effect/index.js';
import {AcceptLane} from './support/watchAcceptFixture.js';

type Fault = (invocation: LaneTaskInvocation) => LaneTaskRunResult | Error;

describe('push containment', () => {
    let lane: AcceptLane;
    beforeEach(() => { lane = new AcceptLane(); });
    afterEach(() => { lane.remove(); });
    const journal = () => join(lane.laneDir, 'coordinator', 'journal', 'coordinator-events.jsonl');
    const accept = () => lane.append({commits: {repo: lane.change('src/one.ts')}});
    const pushes = () => lane.runner.count('git.publish-commits');

    /** The next push ends as `fault` says and never reaches the remote. */
    function failPush(fault: Fault): void {
        const run = lane.runner.run.bind(lane.runner);
        spyOn(lane.runner, 'run').and.callFake(async (invocation) => {
            if (invocation.actionId !== 'git.publish-commits' || pushes() > 0) return await run(invocation);
            lane.runner.invocations.push(invocation);
            const result = fault(invocation);
            if (result instanceof Error) throw result;
            return result;
        });
    }

    it('is not repeated when something of it may be alive and the note of that was not written', async () => {
        const candidate = accept();
        const kept = readFileSync(journal(), 'utf8');
        failPush(() => { writeFileSync(journal(), '{"partial'); return new ProcessContainmentError([12345]); });
        expect((await lane.apply(candidate)).status).not.toBe('accepted');
        writeFileSync(journal(), kept);
        for (let turn = 0; turn < 3; turn += 1) {
            expect([(await lane.apply(candidate)).status, pushes()]).toEqual(['publication-escalated', 1]);
        }
        expect(lane.coordinatorEvents().map(({payload}) => payload)).toEqual([jasmine.objectContaining({pending: [jasmine.objectContaining({reason: 'WATCH_PUBLISH_PROCESS_LEFT'})]})]);
    });

    it('is not repeated when the watcher died before the outcome was journaled', async () => {
        const candidate = accept();
        failPush(() => new Error('lost'));
        await lane.apply(candidate);
        const lines = readFileSync(effectJournalPath(lane.laneDir), 'utf8').trimEnd().split('\n');
        expect(lane.journal().at(-1)).toBe('publish-commits:uncertain');
        writeFileSync(effectJournalPath(lane.laneDir), `${lines.slice(0, -1).join('\n')}\n`);
        writeFileSync(journal(), '');
        expect([(await lane.apply(candidate)).reason, pushes()]).toEqual(['WATCH_PUBLISH_PROCESS_LEFT', 1]);
    });

    it('is repeated once its end is proved, and only one of two watchers starts it', async () => {
        const candidate = accept();
        failPush(({actionId}) => ({outcome: 'cancelled', actionId, taskId: 'wt:git:publish-commits', runId: null, signal: 'SIGTERM', events: [], ended: true}));
        expect((await lane.apply(candidate)).status).toBe('publication-pending');
        expect(readFileSync(effectJournalPath(lane.laneDir), 'utf8').trimEnd().split('\n').at(-1)).toContain('"ended":true');
        await Promise.all([lane.applier().apply(candidate, lane.context), lane.applier().apply(candidate, lane.context)]);
        expect([(await lane.apply(candidate)).status, pushes()]).toEqual(['accepted', 2]);
    });

    it('is not repeated after a result without that proof, whatever else it says', async () => {
        const candidate = accept();
        failPush(({actionId}) => ({outcome: 'cancelled', actionId, taskId: 'wt:git:publish-commits', runId: null, signal: 'SIGTERM', events: []}));
        await lane.apply(candidate);
        expect(readFileSync(effectJournalPath(lane.laneDir), 'utf8')).not.toContain('"ended"');
        expect([(await lane.apply(candidate)).reason, pushes()]).toEqual(['WATCH_PUBLISH_PROCESS_LEFT', 1]);
    });

    it('is not repeated when the group refused the kill, through the real process adapter', async () => {
        const candidate = accept();
        const run = Object.assign(Object.create(ContainedRun.prototype) as ContainedRun, {
            group: join(lane.laneDir, 'no-such-group'), limits: {termGraceMs: 10, killGraceMs: 10, settleMs: 100}
        });
        spyOn(ContainedRun, 'open').and.returnValue(run);
        const real = lane.runner.run.bind(lane.runner);
        spyOn(lane.runner, 'run').and.callFake(async (invocation) => {
            if (invocation.actionId !== 'git.publish-commits') return await real(invocation);
            lane.runner.invocations.push(invocation);
            const {ended} = await new NirvanaProcessInvoker().invoke({executable: '/bin/true', args: [], cwd: lane.laneDir, environment: {}, killSignal: 'SIGTERM', contained: true});
            return {outcome: 'cancelled', actionId: invocation.actionId, taskId: 'wt:git:publish-commits', runId: null, signal: 'SIGTERM', events: [], ended};
        });
        lane.publication = {nonInteractive: () => true, containable: () => true};
        expect((await lane.apply(candidate)).reason).toBe('WATCH_PUBLISH_PROCESS_LEFT');
        for (let turn = 0; turn < 2; turn += 1) expect([(await lane.apply(candidate)).status, pushes()]).toEqual(['publication-escalated', 1]);
    });

    it('does not start where it could not be contained', async () => {
        lane.publication = {nonInteractive: () => false, containable: () => false};
        const report = await lane.apply(accept());
        expect([report.status, report.reason, pushes()]).toEqual(['publication-escalated', 'WATCH_PUBLISH_CONTAINMENT_UNAVAILABLE', 0]);
    });
});

describe('acceptance by the account that implemented', () => {
    it('is refused, whatever the routes say now', async () => {
        const lane = new AcceptLane();
        try {
            const launch = (role: string, session: string, osUser: string) => { lane.launched(role === 'reviewer', session, osUser); };
            launch('implementer', 'msp-batch-B1', 'worker');
            launch('reviewer', 'msp-review-B1-worker', 'worker');
            launch('reviewer', 'msp-review-B1-other', 'other');
            const commits = {repo: lane.change('src/one.ts')};
            const report = await lane.apply(lane.append({session: 'msp-review-B1-worker', commits}));
            expect([report.status, report.reason]).toEqual(['refused', 'GIT_OWNERSHIP_MISMATCH']);
            expect((await lane.apply(lane.append({session: 'msp-review-B1-other', commits}))).status).toBe('accepted');
        } finally {
            lane.remove();
        }
    });
});
