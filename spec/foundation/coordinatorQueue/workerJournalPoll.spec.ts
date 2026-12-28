/**
 * The packaged poll over `state/worker-events.jsonl`, and the per-stream cursor
 * that consumes it. Real journals, the real packaged scan, and the real durable
 * cursor and queue; only the NVB process boundary is replaced.
 */
import {appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {
    isPollTriggersInput, journalPathFor, type PollStream, type PollTriggersInput, type PollTriggersResult
} from '../../../runtime-nvb/handlers/coordinatorWatch/coordinatorWatchTaskContracts.js';
import {runPollTriggers} from '../../../runtime-nvb/handlers/coordinatorWatch/pollTriggersScan.js';
import {WORKER_EVENT_JOURNAL_PATH} from '../../../src/contracts/index.js';
import type {LaneRuntimeContext, LaneTaskRunResult} from '../../../src/contracts/taskRuntime.js';
import type {JsonValue} from '../../../src/contracts/types.js';
import {workerEventJournalPath} from '../../../src/foundation/gitAcceptance/gitAcceptanceOwnership.js';
import {CoordinatorQueue} from '../../../src/foundation/lane/coordinator/queue/CoordinatorQueue.js';
import {CoordinatorReplay} from '../../../src/foundation/lane/coordinator/queue/CoordinatorReplay.js';
import {triggerIngestFromTask} from '../../../src/foundation/lane/coordinator/queue/laneTaskTriggerIngest.js';
import {cursorPath, readCursorDocument} from '../../../src/foundation/lane/coordinator/queue/queuePersistence.js';
import {WatcherPoller} from '../../../src/foundation/lane/coordinator/queue/WatcherPoller.js';
import {routeWatchEvent} from '../../../src/foundation/task/watch/watchTriggerRouting.js';
import {
    LANE_ID, PACK_REVISION, countingIds, cursorFor, durableEvent, files, fixedClock, historyOf, lockFor,
    makeLaneDir, removeLaneDir
} from './support/queueFixtures.js';

const UNSTARTED = {fromSequence: 0, fromByteOffset: 0, expected: null};
const ROLES: Readonly<Record<string, string>> = {handoff: 'implementer', blocked: 'implementer', accept: 'reviewer', reject: 'reviewer'};

function workerEvent(sequence: number, type: string, overrides: Record<string, unknown> = {}) {
    return durableEvent(sequence, type, {
        eventId: `worker-${sequence}`, correlationId: `worker-correlation-${sequence}`,
        payload: {role: ROLES[type] ?? 'implementer', batch: `MSP-0${sequence}`, session: 'session-1'}, ...overrides
    });
}

describe('worker journal poll', () => {
    let laneDir: string;
    let results: PollTriggersResult[];
    beforeEach(() => { laneDir = makeLaneDir(); results = []; append('coordinator'); });
    afterEach(() => { removeLaneDir(laneDir); });

    function append(stream: PollStream, ...events: readonly object[]): void {
        const path = journalPathFor(laneDir, stream);
        mkdirSync(dirname(path), {recursive: true});
        appendFileSync(path, events.map((event) => `${JSON.stringify(event)}\n`).join(''));
    }
    const scan = (overrides: Partial<PollTriggersInput> = {}) => runPollTriggers({
        schemaVersion: 2, operation: 'poll-triggers', laneDir, ...UNSTARTED, worker: UNSTARTED, limit: 128, ...overrides
    });
    const failureOf = (result: PollTriggersResult) => result.ok ? null : result.failure;
    const cursor = () => readCursorDocument(laneDir, LANE_ID, files);

    async function poll(maxQueueLength?: number) {
        const queue = new CoordinatorQueue({laneDir, laneId: LANE_ID, files, lock: lockFor(laneDir), clock: fixedClock(), maxQueueLength});
        const manager = cursorFor(laneDir);
        const replay = new CoordinatorReplay({
            queue, cursor: manager, history: historyOf([]), ids: countingIds('replay'), clock: fixedClock(),
            activePackRevision: () => PACK_REVISION
        });
        const runner = {run: async (invocation: {actionId: string; input: unknown}) => {
            if (!isPollTriggersInput(invocation.input)) throw new Error('input the packaged task would refuse');
            const result = runPollTriggers(invocation.input);
            results.push(result);
            return {outcome: 'completed', actionId: invocation.actionId, taskId: 't', runId: 'r', startedAt: null,
                finishedAt: null, result: JSON.parse(JSON.stringify(result)) as JsonValue, events: []} as LaneTaskRunResult;
        }};
        const report = await new WatcherPoller({
            laneId: LANE_ID, queue, replay, cursor: manager, clock: fixedClock(), ids: countingIds(`poll-${results.length}`),
            ingest: triggerIngestFromTask(runner, {laneDir, laneId: LANE_ID} as LaneRuntimeContext),
            classifier: {classify: (candidate) => ({...routeWatchEvent(candidate), packRevision: PACK_REVISION})},
            m0Sink: async (candidate) => ({handled: routeWatchEvent(candidate).observed}),
            impactScope: () => null, activatedRevision: () => null
        }).poll();
        return {report, entries: queue.snapshot().entries.map(({trigger}) => trigger)};
    }

    it('reads the same canonical path every other worker-event reader uses', () => {
        expect(WORKER_EVENT_JOURNAL_PATH).toBe('state/worker-events.jsonl');
        expect(journalPathFor(laneDir, 'worker')).toBe(join(laneDir, WORKER_EVENT_JOURNAL_PATH));
        expect(workerEventJournalPath(laneDir)).toBe(join(laneDir, WORKER_EVENT_JOURNAL_PATH));
    });

    it('returns every lifecycle event with its batch while the coordinator journal is empty', () => {
        append('worker', ...['handoff', 'blocked', 'accept', 'reject'].map((type, index) => workerEvent(index, type)));
        const result = scan();
        if (!result.ok) return fail(result.failure);
        expect(result.candidates.map(({stream, eventType, batchId}) => [stream, eventType, batchId])).toEqual([
            ['worker', 'handoff', 'MSP-00'], ['worker', 'blocked', 'MSP-01'], ['worker', 'accept', 'MSP-02'], ['worker', 'reject', 'MSP-03']
        ]);
        expect(result.worker.endByteOffset).toBe(result.worker.journalByteLength);
        expect(result.endByteOffset).toBe(0);
    });

    it('merges by time, coordinator first on a tie, without reordering either stream', () => {
        const at = (minute: number) => ({at: `2026-08-08T00:0${minute}:00.000Z`});
        append('coordinator', durableEvent(0, 'coordinator-routed', at(5)), durableEvent(1, 'coordinator-routed', at(2)));
        append('worker', workerEvent(0, 'handoff', at(4)), workerEvent(1, 'reject', at(5)), workerEvent(2, 'handoff', {at: 'not a date'}));
        const result = scan();
        if (!result.ok) return fail(result.failure);
        expect(result.candidates.map((candidate) => candidate.eventId)).toEqual(['worker-0', 'event-0', 'event-1', 'worker-1', 'worker-2']);
    });

    it('treats an absent worker journal as unstarted, but as a mismatch once events were consumed', () => {
        const fresh = scan();
        expect(fresh.ok && fresh.worker.exhausted).toBeTrue();
        const consumed = {fromSequence: 1, fromByteOffset: 10, expected: {anchorDigest: 'd', lastEventId: 'e', byteLength: 10}};
        expect(failureOf(scan({worker: consumed}))).toEqual({code: 'COORDINATOR_POLL_CURSOR_MISMATCH', stream: 'worker'});
    });

    it('refuses records a worker may not write', () => {
        const invalid = [
            workerEvent(0, 'specification-revision-activated'), workerEvent(0, 'coordinator-cycle-complete'),
            workerEvent(0, 'accept', {payload: {role: 'implementer', batch: 'B', session: 's'}}),
            workerEvent(0, 'handoff', {payload: {role: 'constructor', batch: 'B', session: 's'}}),
            workerEvent(0, 'handoff', {payload: {role: 'implementer', session: 's'}})
        ];
        for (const event of invalid) {
            const path = journalPathFor(laneDir, 'worker');
            mkdirSync(dirname(path), {recursive: true});
            writeFileSync(path, `${JSON.stringify(event)}\n`);
            expect(failureOf(scan())).withContext(JSON.stringify(event))
                .toEqual({code: 'COORDINATOR_POLL_WORKER_EVENT_INVALID', stream: 'worker'});
        }
    });

    it('refuses corruption and a symlink out of the lane, and leaves a partial tail unread', () => {
        append('worker', workerEvent(0, 'handoff'));
        const path = journalPathFor(laneDir, 'worker');
        appendFileSync(path, '{"schemaVersion":1');
        const partial = scan();
        expect(partial.ok && partial.worker.partialTail && partial.candidates.length === 1).toBeTrue();
        appendFileSync(path, '\n');
        expect(failureOf(scan())).toEqual({code: 'COORDINATOR_POLL_JOURNAL_UNREADABLE', stream: 'worker'});

        const outside = mkdtempSync(join(tmpdir(), 'wt-outside-'));
        try {
            writeFileSync(join(outside, 'events.jsonl'), `${JSON.stringify(workerEvent(0, 'handoff'))}\n`);
            rmSync(path);
            symlinkSync(join(outside, 'events.jsonl'), path);
            expect(failureOf(scan())).toEqual({code: 'COORDINATOR_POLL_PATH_ESCAPE', stream: 'worker'});
        } finally {
            rmSync(outside, {recursive: true, force: true});
        }
    });

    it('requires the worker position in the input grammar', () => {
        const input = {schemaVersion: 2, operation: 'poll-triggers', laneDir: '/lane', ...UNSTARTED, worker: UNSTARTED, limit: 1};
        expect(isPollTriggersInput(input)).toBeTrue();
        expect(isPollTriggersInput({...input, worker: undefined})).toBeFalse();
        expect(isPollTriggersInput({...input, worker: {...UNSTARTED, path: '/etc/passwd'}})).toBeFalse();
        expect(isPollTriggersInput({...input, worker: {...UNSTARTED, fromSequence: -1}})).toBeFalse();
    });

    it('enqueues a worker event once and then resumes past it without rereading', async () => {
        append('worker', workerEvent(0, 'reject'));
        const first = await poll();
        expect(first.entries.map(({eventType, batchId}) => [eventType, batchId])).toEqual([['reject', 'MSP-00']]);
        expect(first.report.worker).toEqual({fromSequence: 0, scanned: 1, highWaterSequence: 0, cursorAdvancedTo: null});

        const second = await poll();
        expect(second.report.duplicateEventIds).toEqual(['worker-0']);
        expect(second.report.worker.cursorAdvancedTo).toBe('worker-0');
        expect(cursor().lastProcessedSequence).toBe(-1);

        append('worker', workerEvent(1, 'handoff'));
        const third = await poll();
        expect(third.report.scanned).toBe(1);
        expect(third.report.worker.fromSequence).toBe(1);
        expect(third.entries.map((trigger) => trigger.eventId)).toEqual(['worker-0', 'worker-1']);
    });

    it('holds only the stream whose event is unhandled', async () => {
        append('worker', workerEvent(0, 'accept'));
        append('coordinator', durableEvent(0, 'coordinator-routed'), durableEvent(1, 'coordinator-routed'));
        const {report} = await poll();
        expect(report.m0UnhandledEventIds).toEqual(['worker-0']);
        expect(report.cursorAdvancedTo).toBe('event-1');
        expect(report.worker.cursorAdvancedTo).toBeNull();
        expect(cursor().lastProcessedSequence).toBe(1);
        expect(cursor().worker.lastProcessedSequence).toBe(-1);
    });

    it('fences the worker position against truncation', async () => {
        append('worker', workerEvent(0, 'reject'));
        await poll();
        await poll();
        truncateSync(journalPathFor(laneDir, 'worker'), 0);
        await expectAsync(poll()).toBeRejectedWithError(/COORDINATOR_POLL_CURSOR_MISMATCH in the worker journal/);
        expect(cursor().worker.lastProcessedEventId).toBe('worker-0');
    });

    it('keeps an event it could not queue in front of the cursor', async () => {
        append('worker', workerEvent(0, 'handoff'), workerEvent(1, 'reject'));
        await expectAsync(poll(1)).toBeRejectedWithError(/configured maximum of 1/);
        expect(cursor().worker.lastProcessedSequence).toBe(-1);
        expect((await poll()).entries.map((trigger) => trigger.eventId)).toEqual(['worker-0', 'worker-1']);
    });

    it('reads a cursor written before worker events existed and refuses a malformed worker position', async () => {
        append('coordinator', durableEvent(0, 'coordinator-routed'));
        await poll();
        const {worker, ...older} = cursor();
        expect(worker.lastProcessedSequence).toBe(-1);
        files.writeAtomic(cursorPath(laneDir), `${JSON.stringify(older)}\n`);
        expect(cursor()).toEqual({...older, worker});
        files.writeAtomic(cursorPath(laneDir), `${JSON.stringify({...older, worker: {...worker, lastByteOffset: -5}})}\n`);
        expect(cursor).toThrowError(/worker\.lastByteOffset/);
    });
});
