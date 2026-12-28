/**
 * The observer attached to the real mechanical cycle over a real lane directory:
 * real routes, worker journal, and report file. tmux, the model, and time are
 * substituted, so no spec waits, launches, or reaches a paid agent.
 */
import {existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {LaneRuntimeContext} from '../../../src/contracts/taskRuntime.js';
import type {JsonValue} from '../../../src/contracts/types.js';
import {ForegroundWatchMechanicalCycle} from '../../../src/foundation/task/watch/ForegroundWatchMechanicalCycle.js';
import {acceptReport} from '../../../src/foundation/task/watch/accept/watchAcceptContracts.js';
import {dispatchReport} from '../../../src/foundation/task/watch/dispatch/watchDispatchContracts.js';
import {ObservationRecorder} from '../../../src/foundation/task/watch/observe/ObservationRecorder.js';
import {ObserveEvidenceReader} from '../../../src/foundation/task/watch/observe/ObserveEvidenceReader.js';
import {ObserveModelReader, type ObserveModelEndpoint} from '../../../src/foundation/task/watch/observe/ObserveModelReader.js';
import {parseObserveConfig} from '../../../src/foundation/task/watch/observe/observeConfig.js';
import {appendObservation} from '../../../src/foundation/task/watch/observe/observeJournal.js';
import {WatchLaneObserver} from '../../../src/foundation/task/watch/observe/WatchLaneObserver.js';
import {
    WATCH_OBSERVE_JOURNAL_PATH, type WatchObservation, type WatchPassObserver
} from '../../../src/foundation/task/watch/observe/watchObserveContracts.js';
import {renderWatchTick, type WatchReadySummary} from '../../../src/foundation/task/watch/watchMechanicalContracts.js';
import {runPollTriggers} from '../../../runtime-nvb/handlers/coordinatorWatch/pollTriggersScan.js';
import {
    LANE_ID, PACK_REVISION, countingIds, durableEvent, fixedClock, makeLaneDir, removeLaneDir
} from '../coordinatorQueue/support/queueFixtures.js';

const SESSION = 'msp-batch-MSP-01';
const WORKING = '• Working (3s • esc to interrupt)';
const ANSWER = JSON.stringify({verdict: 'attention', codes: ['MODEL_PICKER'], summary: 'A picker is open.', recommendedOperatorSteps: ['Pick one.']});
const ready = (inFlight: readonly string[], candidate?: string): WatchReadySummary => ({
    classification: candidate === undefined ? 'none' : 'unique', pending: 1,
    candidateBatchIds: candidate === undefined ? [] : [candidate], inFlight, unevaluated: []
});

class ObservedLane {
    readonly laneDir = makeLaneDir();
    readonly lines: string[] = [];
    readonly pauses: number[] = [];
    readonly questions: string[] = [];
    settings: Record<string, string> = {WATCH_OBSERVE: 'on'};
    panes: string[] = [WORKING];
    sessions: readonly string[] | null = [SESSION];
    answer: string | null = ANSWER;
    summary = ready(['MSP-01']);

    write(path: string, content: string): void {
        mkdirSync(dirname(join(this.laneDir, path)), {recursive: true});
        writeFileSync(join(this.laneDir, path), content, {mode: 0o600});
    }

    route(model: string): void {
        this.write('coordinator/worker-routes.json', JSON.stringify({schemaVersion: 1, routes: [{
            batchId: 'MSP-01', endpointId: 'ep', osUser: 'worker', cliAdapterId: 'codex-cli', model, effort: 'medium'
        }]}));
    }

    observer(): WatchLaneObserver {
        const sessions = {
            listSessionNames: async () => { if (this.sessions === null) throw new Error('no server'); return this.sessions; }
        };
        const panes = {
            captureVisiblePane: async () => this.panes.length > 1 ? this.panes.shift()! : this.panes[0]
        };
        const endpoint: ObserveModelEndpoint = {ask: async ({input}) => { this.questions.push(input); return this.answer; }};
        let id = 0;
        return new WatchLaneObserver({
            config: () => parseObserveConfig(this.settings),
            evidence: new ObserveEvidenceReader({laneDir: this.laneDir, laneSlug: 'demo', tmuxPrefix: () => 'msp', sessions, panes}),
            model: new ObserveModelReader(endpoint),
            recorder: new ObservationRecorder({
                laneId: LANE_ID, append: (observation) => { appendObservation(this.laneDir, observation); },
                clock: fixedClock(), ids: {nextObservationId: () => `obs-${++id}`}
            }),
            pause: async (milliseconds) => { this.pauses.push(milliseconds); }
        });
    }

    cycle(observer?: WatchPassObserver): ForegroundWatchMechanicalCycle {
        return new ForegroundWatchMechanicalCycle({
            context: () => ({laneDir: this.laneDir, laneId: LANE_ID}) as LaneRuntimeContext, packRevision: async () => PACK_REVISION,
            runner: {run: async ({actionId, input}) => ({
                outcome: 'completed', actionId, taskId: 'wt:coordinator:poll-triggers', runId: 'run-1', startedAt: null, finishedAt: null,
                result: JSON.parse(JSON.stringify(runPollTriggers(input as never))) as JsonValue, events: []
            })},
            acceptor: {apply: async (candidate) => acceptReport(candidate, 'refused')},
            readySet: {project: async () => this.summary},
            dispatcher: {dispatch: async (batchId) => dispatchReport(batchId, 'dispatched', null, null)},
            clock: fixedClock(), ids: countingIds('watch'), observer
        });
    }

    observations(): readonly WatchObservation[] {
        return this.lines.map((line) => {
            expect(line).toMatch(/^WATCH_OBSERVE \{.*\}$/u);
            return JSON.parse(line.slice('WATCH_OBSERVE '.length)) as WatchObservation;
        });
    }
}

const settled = async (): Promise<void> => { for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve)); };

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
        observer.afterPass({inFlight, launched});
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
        expect(report).toBe(lane.lines.map((line) => `${line.slice('WATCH_OBSERVE '.length)}\n`).join(''));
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

    it('stops expecting a session once the implementer recorded a handoff', async () => {
        lane.settings.WATCH_OBSERVE_EVERY = '1';
        lane.sessions = ['other'];
        await pass(['MSP-01']);
        lane.write('state/worker-events.jsonl', `${JSON.stringify(durableEvent(0, 'handoff', {
            payload: {role: 'implementer', batch: 'MSP-01', session: SESSION}
        }))}\n`);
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
        observer.afterPass({inFlight: [], launched: 'MSP-01'});
        await stop();
        await pass(['MSP-01']);
        expect(lane.lines).toEqual([]);
    });
});

describe('the mechanical pass with an observer', () => {
    const signal = new AbortController().signal;
    let lane: ObservedLane;
    beforeEach(() => { lane = new ObservedLane(); lane.write('coordinator/journal/coordinator-events.jsonl', ''); lane.summary = ready([], 'MSP-01'); });
    afterEach(() => { removeLaneDir(lane.laneDir); });

    it('is the same with no observer, a failing one, and one whose tmux and model fail', async () => {
        const plain = await lane.cycle().run(signal);
        expect([plain.dispatch?.status, plain.failures]).toEqual(['dispatched', []]);
        const throwing = await lane.cycle({afterPass: () => { throw new Error('observer broke'); }}).run(signal);
        expect(throwing).toEqual(plain);
        expect(renderWatchTick(1, plain)[0]).not.toContain('"observe"');

        lane.sessions = null;
        const observer = lane.observer();
        const stop = observer.start({write: (line) => { lane.lines.push(line); }});
        expect(await lane.cycle(observer).run(signal)).toEqual(plain);
        await settled();
        expect(lane.observations()[1]).toEqual(jasmine.objectContaining({
            verdict: 'attention', codes: ['ROUTE_MODEL_MISSING', 'OBSERVE_CAPTURE_FAILED']
        }));
        const next = await lane.cycle(observer).run(signal);
        expect(next).toEqual({...plain, observe: {observationId: 'obs-2', verdict: 'attention'}});
        expect(renderWatchTick(2, next)[0]).toMatch(/"observe":\{"observationId":"obs-2","verdict":"attention"\}\}$/u);
        await stop();
    });

    it('returns before a look that never ends', async () => {
        const observer = new WatchLaneObserver({
            config: () => parseObserveConfig({WATCH_OBSERVE: 'on'}), evidence: {read: () => new Promise(() => undefined)},
            model: {read: async () => null}, recorder: {record: () => { throw new Error('unreachable'); }}, pause: async () => undefined
        });
        void observer.start({write: () => undefined});
        lane.summary = ready(['MSP-01']);
        for (let tick = 0; tick < 3; tick += 1) expect((await lane.cycle(observer).run(signal)).ready).toEqual(lane.summary);
    });

    it('leaves nothing in the lane but its report', async () => {
        lane.route('configured-model');
        const observer = lane.observer();
        const stop = observer.start({write: (line) => { lane.lines.push(line); }});
        const before = readFileSync(join(lane.laneDir, 'coordinator', 'worker-routes.json'), 'utf8');
        observer.afterPass({inFlight: ['MSP-01'], launched: null});
        await settled();
        await stop();
        expect(readdirSync(join(lane.laneDir, 'coordinator')).sort()).toEqual(['journal', 'worker-routes.json']);
        expect(readFileSync(join(lane.laneDir, 'coordinator', 'journal', 'coordinator-events.jsonl'), 'utf8')).toBe('');
        expect(readFileSync(join(lane.laneDir, 'coordinator', 'worker-routes.json'), 'utf8')).toBe(before);
        expect(readdirSync(join(lane.laneDir, 'reports'))).toEqual(['watch-observe.jsonl']);
        expect(existsSync(join(lane.laneDir, 'state'))).toBeFalse();
    });
});
