/**
 * The observer attached to the real mechanical cycle over a real lane directory:
 * real routes, worker journal, and report file. tmux, the model, and time are
 * substituted, so no spec waits, launches, or reaches a paid agent.
 */
import {mkdirSync, readFileSync, readdirSync, symlinkSync} from 'node:fs';
import {join} from 'node:path';
import type {LaneRuntimeContext} from '../../../src/contracts/taskRuntime.js';
import type {JsonValue} from '../../../src/contracts/types.js';
import {ForegroundWatchMechanicalCycle} from '../../../src/foundation/task/watch/ForegroundWatchMechanicalCycle.js';
import {acceptReport} from '../../../src/foundation/task/watch/accept/watchAcceptContracts.js';
import {dispatchReport} from '../../../src/foundation/task/watch/dispatch/watchDispatchContracts.js';
import type {BatchLooks} from '../../../src/foundation/task/watch/observe/BatchLooks.js';
import {parseWatchObserverConfig} from '../../../src/foundation/parsing/index.js';
import {WatchLaneObserver} from '../../../src/foundation/task/watch/observe/WatchLaneObserver.js';
import {WATCH_OBSERVE_JOURNAL_PATH, type WatchPassObserver} from '../../../src/foundation/task/watch/observe/watchObserveContracts.js';
import {renderWatchTick, type WatchReadySummary} from '../../../src/foundation/task/watch/watchMechanicalContracts.js';
import {runPollTriggers} from '../../../runtime-nvb/handlers/coordinatorWatch/pollTriggersScan.js';
import {LANE_ID, PACK_REVISION, countingIds, fixedClock, removeLaneDir} from '../coordinatorQueue/support/queueFixtures.js';
import {ObservedLane, SESSION, WORKING, settled} from './support/observedLane.js';

const ready = (inFlight: readonly string[], candidate?: string): WatchReadySummary => ({
    classification: candidate === undefined ? 'none' : 'unique', pending: 1,
    candidateBatchIds: candidate === undefined ? [] : [candidate], inFlight, unevaluated: []
});

function cycleOf(lane: ObservedLane, summary: WatchReadySummary, observer?: WatchPassObserver): ForegroundWatchMechanicalCycle {
    return new ForegroundWatchMechanicalCycle({
        context: () => ({laneDir: lane.laneDir, laneId: LANE_ID}) as LaneRuntimeContext, packRevision: async () => PACK_REVISION,
        runner: {run: async ({actionId, input}) => ({
            outcome: 'completed', actionId, taskId: 'wt:coordinator:poll-triggers', runId: 'run-1', startedAt: null, finishedAt: null,
            result: JSON.parse(JSON.stringify(runPollTriggers(input as never))) as JsonValue, events: []
        })},
        acceptor: {apply: async (candidate) => acceptReport(candidate, 'refused')},
        readySet: {project: async () => summary},
        dispatcher: {dispatch: async (batchId) => dispatchReport(batchId, 'dispatched', null, null)},
        clock: fixedClock(), ids: countingIds('watch'), observer
    });
}

describe('WatchLaneObserver', () => {
    let lane: ObservedLane;
    let observer: WatchLaneObserver;
    let stop: () => Promise<void>;
    beforeEach(() => {
        lane = new ObservedLane();
        lane.route('gpt-5.6-luna');
        observer = lane.observer();
        stop = observer.start({write: (line) => { lane.lines.push(line); }});
    });
    afterEach(async () => { await stop(); removeLaneDir(lane.laneDir); });

    async function pass(inFlight: readonly string[] | null, launched: string | null = null): Promise<void> {
        observer.afterPass({at: lane.clock.now().toISOString(), inFlight, launched, reviews: []});
        await settled();
    }

    it('reports a placeholder route as attention without asking the configured model', async () => {
        lane.route('configured-model');
        lane.settings.WATCH_OBSERVE_MODEL = 'cheap-1';
        lane.panes = ["The 'configured-model' model is not supported"];
        await pass([], 'MSP-01');

        const [baseline, smoke] = lane.observations();
        expect([baseline.trigger, baseline.batchId, baseline.verdict]).toEqual(['attach', null, 'ok']);
        expect(smoke).toEqual(jasmine.objectContaining({
            schemaVersion: 1, laneId: LANE_ID, trigger: 'post-dispatch', batchId: 'MSP-01', session: SESSION, verdict: 'attention',
            codes: ['ROUTE_MODEL_PLACEHOLDER', 'PANE_UNSUPPORTED_MODEL'], route: {model: 'configured-model', effort: 'medium'}, layer: 'rules'
        }));
        expect(lane.pauses).toEqual([20_000]);
        expect(lane.questions).toEqual([]);
    });

    it('names an empty model, which dispatch would refuse to parse', async () => {
        lane.route('');
        await pass(['MSP-01']);
        expect(lane.observations()[0].codes).toEqual(['ROUTE_MODEL_PLACEHOLDER']);
    });

    it('appends each printed record to the report as one line', async () => {
        await pass(['MSP-01']);
        await pass(['MSP-01'], null);
        await pass(['MSP-01'], null);
        const report = readFileSync(join(lane.laneDir, WATCH_OBSERVE_JOURNAL_PATH), 'utf8');
        expect(lane.observations().map(({trigger, verdict}) => [trigger, verdict])).toEqual([['attach', 'ok'], ['heartbeat', 'ok']]);
        expect(report).toBe(lane.lines.filter((line) => line.startsWith('WATCH_OBSERVE ')).map((line) => `${line.slice('WATCH_OBSERVE '.length)}\n`).join(''));
    });

    it('waits for a slow start up to three probes and prints one record', async () => {
        lane.panes = ['', 'Loading', WORKING];
        await pass([], 'MSP-01');
        expect(lane.pauses.length).toBe(3);
        expect(lane.observations()[1]).toEqual(jasmine.objectContaining({trigger: 'post-dispatch', verdict: 'ok', codes: []}));
    });

    it('asks the model only about an undecided pane, and once while it is unchanged', async () => {
        Object.assign(lane.settings, {WATCH_OBSERVE_MODEL: 'cheap-1', WATCH_OBSERVE_EVERY: '1'});
        lane.panes = ['Select a model'];
        await pass(['MSP-01']);
        await pass(['MSP-01']);
        expect(lane.questions.length).toBe(1);
        expect(Object.keys(JSON.parse(lane.questions[0]) as object).sort())
            .toEqual(['batchId', 'paneTail', 'route', 'ruleCodes', 'schemaVersion', 'session', 'trigger']);
        for (const record of lane.observations()) {
            expect(record).toEqual(jasmine.objectContaining({
                layer: 'model', verdict: 'attention', codes: ['PANE_IDLE_AFTER_DISPATCH', 'MODEL_PICKER'], recommendedOperatorSteps: ['Pick one.']
            }));
        }
        expect(lane.lines.join()).not.toContain('paneTail');
    });

    it('keeps the rule finding when the model gives no usable answer', async () => {
        lane.settings.WATCH_OBSERVE_MODEL = 'cheap-1';
        lane.panes = ['Select a model'];
        lane.answer = 'accepted!';
        await pass(['MSP-01']);
        expect(lane.observations()[0]).toEqual(jasmine.objectContaining({
            layer: 'rules', verdict: 'unknown', codes: ['PANE_IDLE_AFTER_DISPATCH', 'OBSERVE_MODEL_UNAVAILABLE']
        }));
    });

    it('stops expecting the implementer session once a handoff is recorded', async () => {
        lane.settings.WATCH_OBSERVE_EVERY = '1';
        lane.sessions = ['other'];
        await pass(['MSP-01']);
        lane.worker('implementer', 'handoff');
        await pass(['MSP-01']);
        expect(lane.observations().map(({verdict, codes}) => [verdict, codes])).toEqual([['attention', ['SESSION_ABSENT']], ['ok', []]]);
    });

    it('says once that a setting is unusable and prints nothing when disabled', async () => {
        lane.settings = {WATCH_OBSERVE: 'maybe'};
        await pass(['MSP-01']);
        await pass(['MSP-01']);
        expect(lane.observations().map(({codes}) => codes)).toEqual([['OBSERVE_CONFIG_INVALID']]);
        lane.settings = {};
        await pass(['MSP-01'], 'MSP-02');
        expect(lane.lines.length).toBe(1);
    });

    it('still prints when the report cannot be written, and never follows a link', async () => {
        lane.write('elsewhere', '');
        mkdirSync(join(lane.laneDir, 'reports'));
        symlinkSync(join(lane.laneDir, 'elsewhere'), join(lane.laneDir, WATCH_OBSERVE_JOURNAL_PATH));
        await pass(['MSP-01']);
        expect(lane.observations()[0].codes).toEqual(['OBSERVE_JOURNAL_FAILED']);
        expect(readFileSync(join(lane.laneDir, 'elsewhere'), 'utf8')).toBe('');
    });

    it('writes nothing after it is stopped', async () => {
        observer.afterPass({at: lane.clock.now().toISOString(), inFlight: [], launched: 'MSP-01', reviews: []});
        await stop();
        await pass(['MSP-01']);
        expect(lane.lines).toEqual([]);
    });
});

describe('the mechanical pass with an observer', () => {
    const signal = new AbortController().signal;
    let lane: ObservedLane;
    const summary = ready([], 'MSP-01');
    beforeEach(() => { lane = new ObservedLane(); lane.write('coordinator/journal/coordinator-events.jsonl', ''); });
    afterEach(() => { removeLaneDir(lane.laneDir); });

    it('is the same with no observer, a failing one, and one whose tmux and model fail', async () => {
        const plain = await cycleOf(lane, summary).run(signal);
        expect([plain.dispatch?.status, plain.failures]).toEqual(['dispatched', []]);
        const throwing = await cycleOf(lane, summary, {afterPass: () => { throw new Error('observer broke'); }}).run(signal);
        expect(throwing).toEqual(plain);
        expect(renderWatchTick(1, plain)[0]).not.toContain('"observe"');

        lane.sessions = null;
        const observer = lane.observer();
        const stop = observer.start({write: (line) => { lane.lines.push(line); }});
        expect(await cycleOf(lane, summary, observer).run(signal)).toEqual(plain);
        await settled();
        expect(lane.observations()[1]).toEqual(jasmine.objectContaining({
            verdict: 'attention', codes: ['ROUTE_MODEL_MISSING', 'OBSERVE_CAPTURE_FAILED']
        }));
        const next = await cycleOf(lane, summary, observer).run(signal);
        expect(next).toEqual({...plain, observe: {observationId: 'obs-2', verdict: 'attention'}});
        expect(renderWatchTick(2, next)[0]).toMatch(/"observe":\{"observationId":"obs-2","verdict":"attention"\}/u);
        await stop();
    });

    it('returns before a look that never ends', async () => {
        const observer = new WatchLaneObserver({
            config: () => parseWatchObserverConfig({WATCH_OBSERVE: 'on'}), automation: lane.automation(), signals: {run: async () => []}, advances: {run: async () => []}, watcherStale: () => false,
            looks: {take: () => new Promise(() => undefined)} as Pick<BatchLooks, 'take'>,
            recorder: {record: () => { throw new Error('unreachable'); }}
        });
        void observer.start({write: () => undefined});
        const waiting = ready(['MSP-01']);
        for (let tick = 0; tick < 3; tick += 1) expect((await cycleOf(lane, waiting, observer).run(signal)).ready).toEqual(waiting);
    });

    it('leaves nothing in the lane but its reports and its own state', async () => {
        lane.route('configured-model');
        const observer = lane.observer();
        const stop = observer.start({write: (line) => { lane.lines.push(line); }});
        const before = readFileSync(join(lane.laneDir, 'coordinator', 'worker-routes.json'), 'utf8');
        observer.afterPass({at: lane.clock.now().toISOString(), inFlight: ['MSP-01'], launched: null, reviews: []});
        await settled();
        await stop();
        expect(readdirSync(join(lane.laneDir, 'coordinator')).sort()).toEqual(['journal', 'reviewer-routes.json', 'worker-routes.json']);
        expect(readFileSync(join(lane.laneDir, 'coordinator', 'journal', 'coordinator-events.jsonl'), 'utf8')).toBe('');
        expect(readFileSync(join(lane.laneDir, 'coordinator', 'worker-routes.json'), 'utf8')).toBe(before);
        expect(readdirSync(join(lane.laneDir, 'reports')).sort()).toEqual(['watch-observe.jsonl', 'watch-operator-attention.jsonl']);
        expect(readdirSync(join(lane.laneDir, 'state'))).toEqual(['watch-observer.json']);
    });
});
