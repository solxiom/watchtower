/**
 * The foreground mechanical pass over a real lane directory: real journals, real
 * `queue.json`/`cursor.json`, the real lane lock, and the real packaged scan
 * (`runPollTriggers`). Only the process boundary is substituted, so the runner
 * double proves which action the watcher invokes and with what input.
 */
import {appendFileSync, existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {LaneRuntimeContext, LaneTaskInvocation, LaneTaskRunResult} from '../../src/contracts/taskRuntime.js';
import type {JsonValue} from '../../src/contracts/types.js';
import {acquireEffectLocks, nodeEffectFileSystem} from '../../src/foundation/effect/index.js';
import {readCursorDocument, readQueueDocument} from '../../src/foundation/lane/coordinator/queue/index.js';
import {
    ForegroundWatchMechanicalCycle, type ForegroundWatchMechanicalCycleOptions
} from '../../src/foundation/task/watch/ForegroundWatchMechanicalCycle.js';
import {acceptReport} from '../../src/foundation/task/watch/accept/watchAcceptContracts.js';
import {dispatchReport, type WatchDispatchStatus} from '../../src/foundation/task/watch/dispatch/watchDispatchContracts.js';
import {renderWatchTick, type WatchReadySummary} from '../../src/foundation/task/watch/watchMechanicalContracts.js';
import {verifiedAcceptedTargets} from '../../src/foundation/task/watch/watchJournalReaders.js';
import {routeWatchEvent} from '../../src/foundation/task/watch/watchTriggerRouting.js';
import {runPollTriggers} from '../../runtime-nvb/handlers/coordinatorWatch/pollTriggersScan.js';
import {isPollTriggersInput} from '../../runtime-nvb/handlers/coordinatorWatch/coordinatorWatchTaskContracts.js';
import {
    LANE_ID, PACK_REVISION, appendPhase, candidateFor, countingIds, durableEvent, files, fixedClock,
    makeLaneDir, planFor, removeLaneDir
} from './coordinatorQueue/support/queueFixtures.js';

const NONE: WatchReadySummary = {classification: 'none', pending: 0, candidateBatchIds: [], inFlight: [], unevaluated: []};
const UNIQUE: WatchReadySummary = {classification: 'unique', pending: 2, candidateBatchIds: ['MSP-01'], inFlight: [], unevaluated: []};

class RecordingDispatcher {
    readonly batches: string[] = [];
    constructor(private readonly status: WatchDispatchStatus = 'dispatched') {}
    async dispatch(batchId: string) {
        this.batches.push(batchId);
        return dispatchReport(batchId, this.status, null, null);
    }
}

function writeJournal(laneDir: string, types: readonly string[]): void {
    const path = join(laneDir, 'coordinator', 'journal', 'coordinator-events.jsonl');
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, types.map((type, sequence) => `${JSON.stringify(durableEvent(sequence, type))}\n`).join(''));
}

class PackagedScanRunner {
    readonly invocations: LaneTaskInvocation[] = [];
    lastResult: unknown = null;

    async run(invocation: LaneTaskInvocation): Promise<LaneTaskRunResult> {
        this.invocations.push(invocation);
        const input: unknown = invocation.input;
        if (!isPollTriggersInput(input)) throw new Error('the watcher sent an input the packaged task would refuse');
        const result = JSON.parse(JSON.stringify(runPollTriggers(input))) as JsonValue;
        this.lastResult = result;
        return {
            outcome: 'completed', actionId: invocation.actionId, taskId: 'wt:coordinator:poll-triggers', runId: 'run-1',
            startedAt: null, finishedAt: null, result, events: []
        };
    }
}

describe('ForegroundWatchMechanicalCycle', () => {
    const signal = new AbortController().signal;
    let laneDir: string;
    let runner: PackagedScanRunner;
    beforeEach(() => { laneDir = makeLaneDir(); runner = new PackagedScanRunner(); });
    afterEach(() => { removeLaneDir(laneDir); });

    function cycle(overrides: Partial<ForegroundWatchMechanicalCycleOptions> = {}): ForegroundWatchMechanicalCycle {
        return new ForegroundWatchMechanicalCycle({
            context: () => ({laneDir, laneId: LANE_ID}) as LaneRuntimeContext, packRevision: async () => PACK_REVISION,
            runner, acceptor: {apply: async (candidate) => acceptReport(candidate, 'refused', 'WATCH_ACCEPT_EVENT_UNRESOLVED')},
            readySet: {project: async () => NONE}, dispatcher: new RecordingDispatcher(), clock: fixedClock(), ids: countingIds('watch'), ...overrides
        });
    }
    const cursor = () => readCursorDocument(laneDir, LANE_ID, files);
    const queue = () => readQueueDocument(laneDir, LANE_ID, files);

    it('invokes coordinator.poll-triggers through the runner and reports no work on an empty journal', async () => {
        writeJournal(laneDir, []);
        const report = await cycle().run(signal);

        expect(runner.invocations.map((call) => call.actionId)).toEqual(['coordinator.poll-triggers']);
        expect(runner.invocations[0].cancellation).toBe(signal);
        expect(runner.invocations[0].invocationEnvelope).toBeUndefined();
        expect(runner.lastResult).toEqual(jasmine.objectContaining({ok: true, operation: 'poll-triggers', candidates: []}));
        expect(report.poll?.reason).toBe('WATCHER_NO_EVENTS');
        expect(report.failures).toEqual([]);
        expect(existsSync(join(laneDir, 'coordinator', 'cursor.json'))).toBeFalse();
        expect(renderWatchTick(1, report)[0]).toContain('"outcome":"no-work"');
    });

    it('ingests a worker verdict appended between two ticks', async () => {
        writeJournal(laneDir, []);
        expect(renderWatchTick(1, await cycle().run(signal))[0]).toContain('"outcome":"no-work"');
        mkdirSync(join(laneDir, 'state'), {recursive: true});
        appendFileSync(join(laneDir, 'state', 'worker-events.jsonl'), `${JSON.stringify(durableEvent(0, 'reject', {
            eventId: 'worker-0', payload: {role: 'reviewer', batch: 'MSP-01', session: 'review-1'}
        }))}\n`);

        const report = await cycle().run(signal);
        const line = renderWatchTick(2, report)[0];
        expect(line).toContain('"outcome":"ingested"');
        expect(line).toContain('"enqueued":1');
        expect(line).toContain('"worker":{"fromSequence":0,"scanned":1,"highWaterSequence":0,"cursorAdvancedTo":null}');
        expect(queue().entries.map(({trigger}) => [trigger.eventType, trigger.batchId, trigger.decisionClass]))
            .toEqual([['reject', 'MSP-01', 'D3']]);
        expect(report.failures).toEqual([]);
    });

    it('advances the durable cursor across observations in one tick and resumes from it in the next', async () => {
        writeJournal(laneDir, ['coordinator-cycle-requested', 'coordinator-routed']);
        const report = await cycle().run(signal);
        expect(report.poll?.cursorAdvancedTo).toBe('event-1');
        expect(cursor().lastProcessedSequence).toBe(1);

        const second = await cycle().run(signal);
        expect(second.poll?.fromSequence).toBe(2);
        expect(second.poll?.reason).toBe('WATCHER_NO_EVENTS');
        expect(second.failures).toEqual([]);
    });

    it('enqueues a judgment event once however many ticks see it', async () => {
        writeJournal(laneDir, ['reject']);
        const first = await cycle().run(signal);
        expect(first.poll?.enqueuedTriggerIds.length).toBe(1);
        expect(cursor().lastProcessedSequence).toBe(-1);

        const second = await cycle({ids: countingIds('later')}).run(signal);
        expect(second.poll?.duplicateEventIds).toEqual(['event-0']);
        await cycle({ids: countingIds('last')}).run(signal);

        expect(cursor().lastProcessedSequence).toBe(0);
        expect(queue().entries.map((entry) => entry.trigger.decisionClass)).toEqual(['D3']);
        expect(queue().entries[0].trigger.packRevision).toBe(PACK_REVISION);
        expect(queue().activeCycleId).toBeNull();
    });

    it('holds the cursor at an acceptance it cannot effect and names the deferral', async () => {
        writeJournal(laneDir, ['coordinator-routed', 'accept', 'coordinator-routed']);
        const report = await cycle().run(signal);

        expect(report.poll?.m0UnhandledEventIds).toEqual(['event-1']);
        expect(cursor().lastProcessedSequence).toBe(0);
        expect(report.deferred).toEqual(['WATCHER_ACCEPT_DEFERRED']);
        expect(queue().entries).toEqual([]);
    });

    it('fails the poll closed on an unregistered event type and leaves the cursor in place', async () => {
        writeJournal(laneDir, ['coordinator-routed', 'made-up-event']);
        const report = await cycle().run(signal);

        expect(report.poll).toBeNull();
        expect(report.failures).toEqual([jasmine.objectContaining({stage: 'poll', reason: 'WATCHER_INGEST_FAILED'})]);
        expect(cursor().lastProcessedSequence).toBe(-1);
    });

    it('refuses a journal rewritten beneath the cursor instead of rescanning it', async () => {
        writeJournal(laneDir, ['coordinator-routed', 'coordinator-routed']);
        await cycle().run(signal);
        writeJournal(laneDir, ['reject']);

        const report = await cycle().run(signal);
        expect(report.failures[0].message).toContain('COORDINATOR_POLL_CURSOR_MISMATCH');
        expect(cursor().lastProcessedSequence).toBe(1);
        expect(queue().entries).toEqual([]);
    });

    it('reports a held lane lock as a failed stage and recovers on the next tick', async () => {
        writeJournal(laneDir, ['coordinator-routed']);
        let release = (): void => undefined;
        const report = await cycle({runner: {run: async (invocation) => {
            const result = await runner.run(invocation);
            const held = acquireEffectLocks(laneDir, ['lane'], nodeEffectFileSystem);
            release = () => { held.release(); };
            return result;
        }}}).run(signal);
        release();
        expect(report.poll).toBeNull();
        expect(report.failures).toEqual([jasmine.objectContaining({stage: 'poll', reason: 'QUEUE_LANE_LOCKED'})]);
        expect(cursor().lastProcessedSequence).toBe(-1);

        expect((await cycle().run(signal)).failures).toEqual([]);
        expect(cursor().lastProcessedSequence).toBe(0);
    });

    it('records an unresolvable runtime context instead of throwing', async () => {
        const context = (): LaneRuntimeContext => {
            throw Object.assign(new Error('absent'), {reason: 'VERSION_NOT_INSTALLED'});
        };
        const report = await cycle({context}).run(signal);
        expect(report.failures).toEqual([{stage: 'poll', reason: 'VERSION_NOT_INSTALLED', message: 'absent'}]);
        expect(report.ready).toEqual(NONE);
    });

    it('keeps the ready-set stage alive when the task fails, on one bounded line', async () => {
        writeJournal(laneDir, []);
        const dispatcher = new RecordingDispatcher();
        const report = await cycle({
            readySet: {project: async () => UNIQUE}, dispatcher,
            runner: {run: async () => { throw Object.assign(new Error(`first\nsecond ${'x'.repeat(500)}`), {reason: 'TASK_RUNTIME_PIN_INVALID'}); }}
        }).run(signal);

        expect(report.ready).toEqual(UNIQUE);
        expect(report.deferred).toEqual(['WATCHER_DISPATCH_DEFERRED']);
        expect(dispatcher.batches).toEqual([]);
        expect(report.dispatch?.reason).toBe('WATCH_DISPATCH_POLL_UNAVAILABLE');
        const lines = renderWatchTick(3, report);
        expect(lines.length).toBe(2);
        expect(lines[1]).toMatch(/^WATCH_TICK_ERROR \{.*"tick":3,"stage":"poll","reason":"TASK_RUNTIME_PIN_INVALID"/);
        expect(lines[1]).not.toContain('\n');
        expect(report.failures[0].message.length).toBe(200);
    });

    it('dispatches a unique ready batch and clears the deferral', async () => {
        writeJournal(laneDir, []);
        for (const status of ['dispatched', 'already-dispatched'] as const) {
            const dispatcher = new RecordingDispatcher(status);
            const report = await cycle({readySet: {project: async () => UNIQUE}, dispatcher}).run(signal);
            expect(dispatcher.batches).toEqual(['MSP-01']);
            expect(report.deferred).withContext(status).toEqual([]);
            expect(renderWatchTick(1, report)[0]).toContain(`"dispatch":{"batchId":"MSP-01","status":"${status}"`);
        }
    });

    it('keeps the deferral when a dispatch is refused, uncertain, or fails', async () => {
        writeJournal(laneDir, []);
        for (const status of ['refused', 'uncertain'] as const) {
            const report = await cycle({readySet: {project: async () => UNIQUE}, dispatcher: new RecordingDispatcher(status)}).run(signal);
            expect(report.deferred).withContext(status).toEqual(['WATCHER_DISPATCH_DEFERRED']);
        }
        const dispatcher = {dispatch: async () => { throw new Error('journal unreadable'); }};
        const report = await cycle({readySet: {project: async () => UNIQUE}, dispatcher}).run(signal);
        expect([report.dispatch, report.deferred]).toEqual([null, ['WATCHER_DISPATCH_DEFERRED']]);
        expect(report.failures).toEqual([{stage: 'dispatch', reason: 'ERR_INTERNAL', message: 'journal unreadable'}]);
    });

    it('never dispatches an empty or ambiguous ready set', async () => {
        writeJournal(laneDir, []);
        for (const classification of ['none', 'ambiguous', 'ambiguous-critical', 'priority-resolved'] as const) {
            const dispatcher = new RecordingDispatcher();
            const ready: WatchReadySummary = {classification, pending: 2, candidateBatchIds: classification === 'none' ? [] : ['A', 'B'], inFlight: [], unevaluated: []};
            const report = await cycle({readySet: {project: async () => ready}, dispatcher}).run(signal);
            expect([dispatcher.batches, report.dispatch, report.deferred]).withContext(classification).toEqual([[], null, []]);
        }
    });

    it('starts no dispatch once the attachment is stopping', async () => {
        writeJournal(laneDir, []);
        const dispatcher = new RecordingDispatcher(), stopping = new AbortController();
        const readySet = {project: async () => { stopping.abort(); return UNIQUE; }};
        const report = await cycle({readySet, dispatcher}).run(stopping.signal);
        expect(dispatcher.batches).toEqual([]);
        expect(report.deferred).toEqual(['WATCHER_DISPATCH_DEFERRED']);
    });

    it('reports a ready-set failure without losing the poll', async () => {
        writeJournal(laneDir, ['coordinator-routed']);
        const report = await cycle({readySet: {project: async () => { throw new Error('index gone'); }}}).run(signal);
        expect(report.poll?.cursorAdvancedTo).toBe('event-0');
        expect(report.failures).toEqual([{stage: 'ready-set', reason: 'ERR_INTERNAL', message: 'index gone'}]);
    });

    it('suppresses a trigger whose cycle is journaled beyond the first history page', async () => {
        writeJournal(laneDir, [...Array.from({length: 250}, () => 'coordinator-routed'), 'handoff']);
        await cycle().run(signal);
        await cycle().run(signal);
        expect(queue().entries.map((entry) => entry.trigger.eventId)).toEqual(['event-250']);
        const journal = join(laneDir, 'coordinator', 'journal', 'coordinator-events.jsonl');
        appendFileSync(journal, `${JSON.stringify(durableEvent(251, 'coordinator-cycle-requested', {
            cycleId: 'cycle-x', correlationId: 'shared'
        }))}\n${JSON.stringify(durableEvent(252, 'coordinator-cycle-complete', {cycleId: 'cycle-x'}))}\n${
            JSON.stringify(durableEvent(253, 'handoff', {correlationId: 'shared'}))}\n`);

        const report = await cycle().run(signal);
        expect(report.poll?.duplicateEventIds).toContain('event-253');
        expect(queue().entries.length).toBe(1);
    });
});

describe('watcher routing and acceptance evidence', () => {
    it('never routes a judgment event to M0 and observes only bookkeeping records', () => {
        for (const eventType of ['handoff', 'blocked', 'reject', 'specification-blocker-detected', 'coordinator-escalated']) {
            expect(routeWatchEvent(candidateFor('x', {eventType})).decisionClass).withContext(eventType).not.toBe('M0');
        }
        expect(routeWatchEvent(candidateFor('x', {eventType: 'accept'}))).toEqual(jasmine.objectContaining({decisionClass: 'M0', observed: false}));
        expect(() => routeWatchEvent(candidateFor('x', {eventType: 'constructor'}))).toThrowError(/not registered/);
    });

    it('counts only a verified acceptance effect', () => {
        const laneDir = makeLaneDir();
        try {
            expect(verifiedAcceptedTargets(laneDir).size).toBe(0);
            appendPhase(laneDir, planFor('c1'), 'attempted', 0, 'effect-0');
            expect(verifiedAcceptedTargets(laneDir).size).toBe(0);
            appendPhase(laneDir, planFor('c1'), 'verified', 1, 'effect-1');
            expect([...verifiedAcceptedTargets(laneDir)]).toEqual(['CA-13']);
        } finally {
            removeLaneDir(laneDir);
        }
    });
});
