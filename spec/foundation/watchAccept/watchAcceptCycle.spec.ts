/**
 * The whole mechanical pass over a worker journal that holds an `accept`: the
 * real packaged scan, queue, cursor, applier, and CA-12 adapter.
 */
import {join} from 'node:path';
import type {LaneTaskInvocation, LaneTaskRunResult} from '../../../src/contracts/taskRuntime.js';
import type {JsonValue} from '../../../src/contracts/types.js';
import {readQueueDocument} from '../../../src/foundation/lane/coordinator/queue/index.js';
import {dispatchReport} from '../../../src/foundation/task/watch/dispatch/watchDispatchContracts.js';
import {ForegroundWatchMechanicalCycle} from '../../../src/foundation/task/watch/ForegroundWatchMechanicalCycle.js';
import {renderWatchTick} from '../../../src/foundation/task/watch/watchMechanicalContracts.js';
import {summarizeReadySet, type PackGraph} from '../../../src/foundation/task/watch/WatchReadySetProjection.js';
import {isPollTriggersInput} from '../../../runtime-nvb/handlers/coordinatorWatch/coordinatorWatchTaskContracts.js';
import {runPollTriggers} from '../../../runtime-nvb/handlers/coordinatorWatch/pollTriggersScan.js';
import {appendPhase, countingIds, files, fixedClock, planFor} from '../coordinatorQueue/support/queueFixtures.js';
import {LANE} from '../watchDispatch/support/watchDispatchFixture.js';
import {AcceptLane, VERIFIED_PUSH, VERIFIED_RECORD} from './support/watchAcceptFixture.js';

async function packagedScan(invocation: LaneTaskInvocation): Promise<LaneTaskRunResult> {
    const input: unknown = invocation.input;
    if (!isPollTriggersInput(input)) throw new Error('the packaged task would refuse this input');
    return {
        outcome: 'completed', actionId: invocation.actionId, taskId: 'wt:coordinator:poll-triggers', runId: 'run-1',
        startedAt: null, finishedAt: null, events: [], result: JSON.parse(JSON.stringify(runPollTriggers(input))) as JsonValue
    };
}

describe('a mechanical cycle over a reviewer accept', () => {
    let lane: AcceptLane;
    let dispatched: string[];
    beforeEach(() => {
        lane = new AcceptLane();
        dispatched = [];
        const plan = {...planFor('dispatch-b1'), laneId: LANE, effect: 'dispatch-batch' as const, targetIds: ['B1']};
        for (const [sequence, phase] of (['prepared', 'attempted', 'verified'] as const).entries()) {
            appendPhase(lane.laneDir, plan, phase, sequence, `dispatch-${sequence}`);
        }
    });
    afterEach(() => { lane.remove(); });

    /** B1 is dispatched and B2 depends on it. */
    const summarize = () => summarizeReadySet({
        batchIndex: [...lane.pack.batches.values()] as unknown as PackGraph['batchIndex'],
        dependencies: [{batchId: 'B2', dependsOnBatchId: 'B1'}], repositoryClaims: lane.pack.claims
    }, {laneId: LANE, laneDir: lane.laneDir});
    const acceptEffects = () => lane.journal().filter((entry) => !entry.startsWith('dispatch-batch'));

    function run(signal = new AbortController().signal) {
        return new ForegroundWatchMechanicalCycle({
            context: () => lane.context, packRevision: async () => 'seal-1', runner: {run: packagedScan}, acceptor: lane.applier(),
            readySet: {project: async () => summarize()}, clock: fixedClock(), ids: countingIds('watch'),
            dispatcher: {dispatch: async (batchId) => { dispatched.push(batchId); return dispatchReport(batchId, 'dispatched', null, null); }}
        }).run(signal);
    }

    it('records the acceptance and dispatches the batch it unlocked in the same pass', async () => {
        const {eventId} = lane.append({commits: {repo: lane.change('src/one.ts')}});
        expect(summarize()).toEqual(jasmine.objectContaining({classification: 'none', candidateBatchIds: [], inFlight: ['B1'], pending: 2}));
        const report = await run();

        expect(report.failures).toEqual([]);
        expect(report.poll?.m0UnhandledEventIds).toEqual([]);
        expect(report.poll?.worker.cursorAdvancedTo).toBe(eventId);
        expect(report.accepts).toEqual([{eventId, batchId: 'B1', status: 'accepted', reason: null, detail: null}]);
        expect(report.ready).toEqual(jasmine.objectContaining({classification: 'unique', candidateBatchIds: ['B2'], inFlight: [], pending: 1}));
        expect(dispatched).toEqual(['B2']);
        expect(report.deferred).toEqual([]);
        expect(acceptEffects()).toEqual([...VERIFIED_RECORD, ...VERIFIED_PUSH]);
        expect(readQueueDocument(lane.laneDir, LANE, files).entries).toEqual([]);
        expect(renderWatchTick(1, report)[0]).toContain(`"accepts":[{"eventId":"${eventId}","batchId":"B1","status":"accepted"`);

        const next = await run();
        expect([next.accepts, next.poll?.reason]).toEqual([[], 'WATCHER_NO_EVENTS']);
        expect(acceptEffects().length).toBe(6);
    });

    it('replays an accept that waits behind an unsettled handoff without a second effect', async () => {
        lane.append({type: 'handoff', role: 'implementer', session: 'worker-1'});
        lane.append({commits: {repo: lane.change('src/one.ts')}});
        const first = await run();
        const second = await run();

        expect([first, second].map(({accepts}) => accepts.map(({status}) => status))).toEqual([['accepted'], ['accepted']]);
        expect(acceptEffects()).toEqual([...VERIFIED_RECORD, ...VERIFIED_PUSH]);
        expect(second.poll?.worker.cursorAdvancedTo).toBe('worker-1');
    });

    it('holds the cursor on a refused accept, keeps B2 locked, and recovers from a corrected one', async () => {
        const sha = lane.change('src/one.ts');
        const {eventId} = lane.append({commits: {repo: 'short'}});
        const held = await run();
        expect(held.poll?.m0UnhandledEventIds).toEqual([eventId]);
        expect(held.poll?.worker.cursorAdvancedTo).toBeNull();
        expect(held.deferred).toEqual(['WATCHER_ACCEPT_DEFERRED']);
        expect(held.accepts[0].reason).toBe('WATCH_ACCEPT_COMMITS_INVALID');
        expect([dispatched, acceptEffects()]).toEqual([[], []]);

        lane.append({commits: {repo: sha}});
        const recovered = await run();
        expect(recovered.accepts.map(({status}) => status)).toEqual(['superseded', 'accepted']);
        expect([recovered.deferred, dispatched]).toEqual([[], ['B2']]);
    });

    it('starts no acceptance once the attachment is stopping', async () => {
        lane.append({commits: {repo: lane.change('src/one.ts')}});
        const stopping = new AbortController();
        stopping.abort();
        const report = await run(stopping.signal);
        expect(report.accepts.map(({reason}) => reason)).toEqual(['WATCH_ACCEPT_STOPPING']);
        expect(acceptEffects()).toEqual([]);
        expect(lane.lane.git('--git-dir', join(lane.lane.root, 'remote.git'), 'log', '--oneline', 'main').trim().split('\n').length).toBe(2);
    });
});
