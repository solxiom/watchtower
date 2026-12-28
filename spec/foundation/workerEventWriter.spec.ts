import {execFile, spawnSync} from 'node:child_process';
import {chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {withWorkerJournalLock} from '../../src/foundation/lane/workerEvents/workerEventPersistence.js';
import {WorkerEventWriter} from '../../src/foundation/lane/index.js';
import {readWorkerEventJournal} from '../../src/foundation/gitAcceptance/index.js';
import {acquireWriteLock} from '../../src/foundation/storage/sqliteWriteLock.js';
import {nodeEffectFileSystem} from '../../src/foundation/effect/index.js';
import {runPollTriggers} from '../../runtime-nvb/handlers/coordinatorWatch/pollTriggersScan.js';
import {createLane, createReadCommandFixture, type ReadCommandFixture} from '../basic/readCommandFixtures.js';

const run = promisify(execFile);
const LANE_ID = '11111111-1111-4111-8111-111111111111';
const EVENT = {type: 'handoff', role: 'implementer', batch: 'B1', session: 'worker-1'};
const POSITION = {fromSequence: 0, fromByteOffset: 0, expected: null};

describe('durable worker event writer', () => {
    let fixture: ReadCommandFixture;
    let laneDir: string;
    let journal: string;
    let writer: WorkerEventWriter;
    beforeEach(() => {
        fixture = createReadCommandFixture();
        laneDir = createLane(fixture, {laneId: LANE_ID, packAvailable: false});
        journal = join(laneDir, 'state', 'worker-events.jsonl');
        mkdirSync(join(laneDir, 'coordinator', 'journal'), {recursive: true});
        writeFileSync(join(laneDir, 'coordinator', 'journal', 'coordinator-events.jsonl'), '');
        writeFileSync(join(laneDir, 'coordinator', 'routing-policy.json'), '{"policyVersion":"policy-v1"}');
        writer = new WorkerEventWriter();
    });
    afterEach(() => fixture.remove());

    function append(input: unknown = EVENT) {
        return writer.append({cwd: fixture.controlHome, lane: 'lane-a', environment: {WATCHTOWER_DATA_HOME: fixture.dataHome}}, input);
    }

    it('writes contiguous canonical records accepted by the reader and the packaged poll', async () => {
        const handoff = await append();
        await append({...EVENT, type: 'reject', role: 'reviewer'});
        await append({...EVENT, type: 'accept', role: 'reviewer', commits: {main: 'a'.repeat(40)}});
        const records = readWorkerEventJournal(laneDir, nodeEffectFileSystem);
        expect(records.map(record => [record.sequence, record.type])).toEqual([[0, 'handoff'], [1, 'reject'], [2, 'accept']]);
        expect(records[2].payload.commits).toEqual({main: 'a'.repeat(40)});
        expect<unknown>(handoff).toEqual(jasmine.objectContaining({laneId: LANE_ID, policyVersion: 'policy-v1', producer: 'coordinator-worker-event'}));
        expect(new Set(records.map(record => record.eventId)).size).toBe(3);
        const result = runPollTriggers({schemaVersion: 2, operation: 'poll-triggers', laneDir, ...POSITION, worker: POSITION, limit: 128});
        if (!result.ok) return fail(result.failure);
        expect(result.candidates.map(item => [item.batchId, item.eventType])).toEqual([['B1', 'handoff'], ['B1', 'reject'], ['B1', 'accept']]);
    });

    it('refuses incorrect pairs, unknown flags, and commits outside acceptance', async () => {
        for (const input of [{...EVENT, type: 'accept'}, {...EVENT, role: 'reviewer'}, {...EVENT, type: 'reject'},
            {...EVENT, type: 'bogus'}, {...EVENT, role: 'unknown'}, {...EVENT, sequence: 4}, {...EVENT, commits: {main: 'a'.repeat(40)}},
            {...EVENT, type: 'accept', role: 'reviewer', commits: {main: 'short'}},
            {...EVENT, type: 'accept', role: 'reviewer', commits: `{"main":"${'a'.repeat(40)}","main":"${'b'.repeat(40)}"}`}]) {
            await expectAsync(append(input)).toBeRejectedWithError(/Invalid arguments/);
        }
        expect<unknown>((await append({...EVENT, type: 'blocked'})).sequence).toBe(0);
        expect<unknown>((await append({...EVENT, type: 'blocked', role: 'reviewer'})).sequence).toBe(1);
    });

    it('preserves a partial tail, a sequence gap and duplicate history', async () => {
        const first = await append();
        const line = `${JSON.stringify(first)}\n`;
        for (const malformed of [JSON.stringify(first), `${JSON.stringify({...first, sequence: 2})}\n`,
            line + line, line + `${JSON.stringify({...first, sequence: 1})}\n`]) {
            writeFileSync(journal, malformed);
            await expectAsync(append()).toBeRejectedWithError(/Integrity validation/);
            expect(readFileSync(journal, 'utf8')).toBe(malformed);
        }
    });

    it('refuses linked and writable journals', async () => {
        const outside = join(fixture.root, 'outside');
        writeFileSync(outside, '');
        symlinkSync(outside, journal);
        await expectAsync(append()).toBeRejectedWithError(/Path authorization/);
        expect(readFileSync(outside, 'utf8')).toBe('');
        rmSync(journal);
        writeFileSync(journal, '');
        chmodSync(journal, 0o666);
        await expectAsync(append()).toBeRejectedWithError(/Path authorization/);
        expect(readFileSync(journal, 'utf8')).toBe('');
    });

    it('holds a real kernel flock throughout the mutation callback', async () => {
        const path = join(laneDir, 'state', 'lane.lock');
        await withWorkerJournalLock(laneDir, () => {
            expect(spawnSync('flock', ['-n', path, 'true']).status).toBe(1);
        });
        expect<unknown>((await append()).sequence).toBe(0);
    });

    it('refuses a held existing lane lock with no append', async () => {
        const lock = await acquireWriteLock(join(laneDir, 'state', 'lane.lock'));
        try {
            await expectAsync(append()).toBeRejectedWithError(/lock conflict/);
            expect(readWorkerEventJournal(laneDir, nodeEffectFileSystem)).toEqual([]);
        } finally { await lock.release(); }
        expect<unknown>((await append()).sequence).toBe(0);
    }, 10000);

    it('refuses a world-writable state directory', async () => {
        chmodSync(join(laneDir, 'state'), 0o777);
        await expectAsync(append()).toBeRejectedWithError(/Path authorization/);
    });

    it('serializes two real CLI processes and emits JSON envelopes', async () => {
        const args = ['--input-type=module', '--eval', 'import run from "./build/src/cli.js"; await run(...process.argv.slice(1));', '--', 'worker', 'event', 'append', `--workspace=${fixture.controlHome}`, '--lane=lane-a',
            '--type=handoff', '--role=implementer', '--batch=B1', '--session=worker-1', '--json'];
        for (const extra of ['append', '--journal=/tmp/forbidden', '--type=reject']) {
            const invalid = spawnSync(process.execPath, [...args, extra], {encoding: 'utf8'});
            expect(invalid.status).toBe(2);
            expect(invalid.stderr).toContain('ERR_INVALID_ARGUMENT');
        }
        expect(readWorkerEventJournal(laneDir, nodeEffectFileSystem)).toEqual([]);
        const results = await Promise.all([run(process.execPath, args), run(process.execPath, args)]);
        expect(results.map(({stdout}) => JSON.parse(stdout).data.sequence).sort()).toEqual([0, 1]);
        expect(readWorkerEventJournal(laneDir, nodeEffectFileSystem).map(record => record.sequence)).toEqual([0, 1]);
    });
});
