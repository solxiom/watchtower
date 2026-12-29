/** The worker signal journal: what may be emitted, how it is settled, and what damage does. */
import {execFile, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {WORKER_AGENT_SIGNAL_CURSOR_PATH, WORKER_AGENT_SIGNAL_JOURNAL_PATH, parseWorkerAgentSignal, type WorkerAgentSignalRecordV1} from '../../src/contracts/workerSignals.js';
import {WorkerSignalEmitter, WorkerSignalInbox} from '../../src/foundation/lane/index.js';
import {acquireWriteLock} from '../../src/foundation/storage/sqliteWriteLock.js';
import {compileSchemaValidator} from '../../src/foundation/task/runtime/laneTaskSchemaValidation.js';
import {createLane, createReadCommandFixture, type ReadCommandFixture} from '../basic/readCommandFixtures.js';

const run = promisify(execFile);
const LANE_ID = '11111111-1111-4111-8111-111111111111';
const CORRELATION = '22222222-2222-4222-8222-222222222222';
const SIGNAL = {role: 'implementer', batchId: 'B1', session: 'worker-1', reason: 'question', message: 'Which port?'};

describe('WorkerAgentSignal journal', () => {
    let fixture: ReadCommandFixture;
    let laneDir: string;
    let journal: string;
    let inbox: WorkerSignalInbox;
    beforeEach(() => {
        fixture = createReadCommandFixture();
        laneDir = createLane(fixture, {laneId: LANE_ID, packAvailable: false});
        mkdirSync(join(laneDir, 'state'), {recursive: true});
        journal = join(laneDir, WORKER_AGENT_SIGNAL_JOURNAL_PATH);
        inbox = new WorkerSignalInbox(laneDir, {now: () => new Date()});
    });
    afterEach(() => fixture.remove());

    const emit = (input: unknown = SIGNAL, lane = 'lane-a') => new WorkerSignalEmitter()
        .emit({cwd: fixture.controlHome, lane, environment: {WATCHTOWER_DATA_HOME: fixture.dataHome}}, input);
    const records = () => readFileSync(journal, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as WorkerAgentSignalRecordV1);
    const cursor = () => JSON.parse(readFileSync(join(laneDir, WORKER_AGENT_SIGNAL_CURSOR_PATH), 'utf8')) as object;

    it('goes from pending to drained with a cursor that only advances', async () => {
        expect(inbox.pending()).toEqual([]);
        const first = await emit();
        const second = await emit({...SIGNAL, reason: 'idle', message: undefined});
        expect([first.sequence, second.sequence, first.pending]).toEqual([0, 1, true]);
        expect(cursor()).toEqual({schemaVersion: 1, nextSequence: 2, lastDrainedSequence: -1});
        expect(inbox.pending().map(({signalId}) => signalId)).toEqual([first.signalId, second.signalId]);

        await inbox.settle(new Map([[second.signalId, 'obs-2']]));
        expect(cursor()).toEqual({schemaVersion: 1, nextSequence: 2, lastDrainedSequence: -1});
        await inbox.settle(new Map([[first.signalId, 'obs-1']]));
        expect(cursor()).toEqual({schemaVersion: 1, nextSequence: 2, lastDrainedSequence: 1});
        expect(records().map(({status, observePassId}) => [status, observePassId])).toEqual([['drained', 'obs-1'], ['drained', 'obs-2']]);
        expect(inbox.pending()).toEqual([]);
        expect((await emit()).sequence).toBe(2);
    });

    it('writes records its published schema accepts', async () => {
        const {signalId} = await emit();
        await emit({role: 'other', session: 'wt-developer', reason: 'other', message: 'Done with my slice.'});
        await inbox.settle(new Map([[signalId, 'obs-1']]));
        const bundle = JSON.parse(readFileSync(join(process.cwd(), 'docs', 'spec', 'schemas', 'v1.schema.json'), 'utf8')) as Record<string, unknown>;
        const schema = compileSchemaValidator({$defs: bundle.$defs, $ref: '#/$defs/workerAgentSignal'});
        for (const record of records()) expect(schema?.validate(record)).withContext(JSON.stringify(record)).toBeTrue();
        const [drained, pending] = records();
        for (const bad of [{...pending, reason: 'bored'}, {...pending, message: undefined}, {...pending, drainedAt: drained.drainedAt},
            {...drained, observePassId: undefined}, {...drained, batchId: undefined}, {...drained, extra: 1}]) {
            const value: unknown = JSON.parse(JSON.stringify(bad));
            expect([schema?.validate(value), parseWorkerAgentSignal(value)]).withContext(JSON.stringify(bad)).toEqual([false, null]);
        }
    });

    it('answers only the newest of equal signals and supersedes the older ones', async () => {
        const [older, , newer] = [await emit(), await emit({...SIGNAL, message: 'Another one?'}), await emit()];
        expect(inbox.pending().map(({sequence}) => sequence)).toEqual([1, 2]);
        await inbox.settle(new Map([[newer.signalId, 'obs-1']]));
        const late = await emit();
        await inbox.settle(new Map([[newer.signalId, 'obs-1']]));
        expect(records().map(({status}) => status)).toEqual(['superseded', 'pending', 'drained', 'pending']);
        expect(records()[0].signalId).toBe(older.signalId);
        expect(records()[3].signalId).toBe(late.signalId);
    });

    it('returns the pending signal of a repeated correlation, and a new one once it is settled', async () => {
        const first = await emit({...SIGNAL, correlationId: CORRELATION});
        expect(await emit({...SIGNAL, correlationId: CORRELATION})).toEqual(first);
        await inbox.settle(new Map([[first.signalId, 'obs-1']]));
        expect((await emit({...SIGNAL, correlationId: CORRELATION})).sequence).toBe(1);
    });

    it('refuses anything outside the closed input and writes nothing', async () => {
        for (const change of [{reason: 'bored'}, {role: 'boss'}, {batchId: undefined}, {batchId: 'a b'}, {session: 'a:b'}, {session: undefined},
            {message: 'a\nb'}, {message: '\u001b[2J'}, {message: 'x'.repeat(513)}, {message: ' '}, {reason: 'other', message: undefined},
            {correlationId: 'nope'}, {status: 'drained'}]) {
            await expectAsync(emit({...SIGNAL, ...change})).withContext(JSON.stringify(change)).toBeRejectedWithError(/Invalid arguments/);
        }
        await expectAsync(emit(SIGNAL, 'another-lane')).toBeRejected();
        expect(existsSync(journal)).toBeFalse();
    });

    it('keeps a damaged or shortened journal as it is', async () => {
        await emit();
        await emit();
        const whole = readFileSync(journal, 'utf8');
        const [line] = whole.split('\n');
        for (const damaged of [whole.trimEnd(), `${line}\n`, `${line}\n${line}\n`, '{}\n', whole.replace('"sequence":1', '"sequence":3')]) {
            writeFileSync(journal, damaged);
            await expectAsync(emit()).toBeRejectedWithError(/Integrity validation/);
            await expectAsync(inbox.settle(new Map([['x', 'obs']]))).toBeRejected();
            expect(readFileSync(journal, 'utf8')).toBe(damaged);
        }
    });

    it('derives a missing, unreadable, or older cursor again', async () => {
        await emit();
        for (const text of ['junk', '{"schemaVersion":1,"nextSequence":0,"lastDrainedSequence":-1}']) {
            writeFileSync(join(laneDir, WORKER_AGENT_SIGNAL_CURSOR_PATH), text);
            await emit();
        }
        expect(cursor()).toEqual({schemaVersion: 1, nextSequence: 3, lastDrainedSequence: -1});
    });

    it('recovers from a replacement that a crash left staged', async () => {
        const {signalId} = await emit();
        writeFileSync(`${journal}.tmp`, 'half');
        await inbox.settle(new Map([[signalId, 'obs-1']]));
        expect(records()[0].status).toBe('drained');
        expect(existsSync(`${journal}.tmp`)).toBeFalse();
    });

    it('never writes through a link', async () => {
        const outside = join(fixture.root, 'outside');
        writeFileSync(outside, '');
        symlinkSync(outside, journal);
        await expectAsync(emit()).toBeRejectedWithError(/Path authorization/);
        expect(readFileSync(outside, 'utf8')).toBe('');
    });

    it('waits for the lane lock and gives up without writing', async () => {
        const lock = await acquireWriteLock(join(laneDir, 'state', 'lane.lock'));
        try { await expectAsync(emit()).toBeRejectedWithError(/lock conflict/); } finally { await lock.release(); }
        expect(existsSync(journal)).toBeFalse();
    }, 10_000);

    it('serializes real CLI processes and prints the documented result', async () => {
        const args = ['--input-type=module', '--eval', 'import run from "./build/src/cli.js"; await run(...process.argv.slice(1));', '--',
            'worker', 'signal', 'emit', `--workspace=${fixture.controlHome}`, `--lane=${LANE_ID}`, '--role=implementer', '--batch=B1',
            '--session=worker-1', '--reason=question', '--message=Is a=b=c 100% "ok"?', '--json'];
        for (const extra of ['append', '--type=handoff', '--reason=idle']) {
            const refused = spawnSync(process.execPath, [...args, extra], {encoding: 'utf8'});
            expect([refused.status, refused.stderr.includes('ERR_INVALID_ARGUMENT')]).withContext(extra).toEqual([2, true]);
        }
        const results = await Promise.all([1, 2, 3].map(() => run(process.execPath, args)));
        const data = results.map(({stdout}) => (JSON.parse(stdout) as {data: Record<string, unknown>}).data);
        expect(data.map(({sequence}) => sequence).sort()).toEqual([0, 1, 2]);
        expect(Object.keys(data[0]).sort()).toEqual(['emittedAt', 'pending', 'sequence', 'signalId']);
        expect(records().map(({sequence, message}) => [sequence, message])).toEqual([0, 1, 2].map((sequence) => [sequence, 'Is a=b=c 100% "ok"?']));
    }, 30_000);
});
