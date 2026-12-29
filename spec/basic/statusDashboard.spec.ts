/** `wt status` over a real lane: a compiled 8-batch pack index, CA-10's journal writer, and both renderings. */
import Ajv2020 from 'ajv/dist/2020.js';
import {appendFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {userInfo} from 'node:os';
import {basename, join} from 'node:path';
import type {EffectPhase, EffectPlan} from '../../src/contracts/effects.js';
import type {LaneStatusV1} from '../../src/contracts/index.js';
import {appendEffectPhase, nodeEffectFileSystem, readEffectJournal} from '../../src/foundation/effect/index.js';
import {LaneBatchEvidenceReader} from '../../src/foundation/lane/index.js';
import {renderLaneStatus} from '../../src/foundation/presentation/index.js';
import {isRfc3339DateTime} from '../../src/foundation/schemaComposition/rfc3339DateTime.js';
import {loadV1SchemaBundle} from '../../src/foundation/schemaComposition/schemaBundle.js';
import {StatusProjection} from '../../src/foundation/status/index.js';
import {buildChainFixture, compileChainIndex} from '../foundation/support/indexQueryFixtures.js';
import {createLane, createReadCommandFixture, treeSnapshot, writeJson, type ReadCommandFixture} from './readCommandFixtures.js';

/** The lane the chain fixture compiles its index for. */
const LANE_ID = '9d0ee3d2-8833-4fb7-b112-8438f04f57d2';

describe('wt status operator dashboard', () => {
    let fixture: ReadCommandFixture;
    let laneDir: string;
    let minute: number;

    beforeEach(async () => {
        minute = 0;
        fixture = createReadCommandFixture();
        laneDir = createLane(fixture, {laneId: LANE_ID});
        const indexRoot = join(laneDir, 'coordinator', 'index', 'pack');
        mkdirSync(indexRoot, {recursive: true});
        const {indexDir} = await compileChainIndex(buildChainFixture({count: 8}), indexRoot);
        const manifest = JSON.parse(readFileSync(join(indexDir, 'index-manifest.json'), 'utf8'));
        writeJson(join(indexRoot, 'current.json'), {indexId: basename(indexDir), packSealId: manifest.packSealId,
            databaseSchemaVersion: manifest.databaseSchemaVersion, compilerVersion: manifest.compilerVersion,
            manifestDigest: manifest.source.manifestDigest});
    });
    afterEach(() => fixture.remove());

    const now = () => new Date(Date.UTC(2026, 7, 1, 10, minute++));

    function record(effect: 'dispatch-batch' | 'record-acceptance', batchId: string, phases: readonly EffectPhase[]): void {
        const plan = {laneId: LANE_ID, cycleId: 'cycle', proposalId: 'proposal', policyVersion: 'v1', effect, actionId: 'action',
            idempotencyKey: `${effect}:${batchId}`, preconditionDigest: 'digest', targetIds: [batchId], parameters: {}} as unknown as EffectPlan;
        for (const phase of phases) {
            const {nextSequence} = readEffectJournal(laneDir, nodeEffectFileSystem);
            appendEffectPhase(laneDir, plan, phase, phase, nextSequence,
                {files: nodeEffectFileSystem, clock: {now}, ids: {nextEventId: () => `effect-${nextSequence}`}});
        }
    }
    const accept = (batchId: string) => record('record-acceptance', batchId, ['prepared', 'attempted', 'verified']);
    const dispatch = (batchId: string) => record('dispatch-batch', batchId, ['prepared', 'attempted', 'verified']);

    function handoff(batch: string): void {
        appendFileSync(join(laneDir, 'state', 'worker-events.jsonl'), `${JSON.stringify({
            schemaVersion: 1, eventId: 'handoff-1', type: 'handoff', sequence: 0, at: now().toISOString(), laneId: LANE_ID,
            producer: 'coordinator-worker-event', correlationId: 'handoff-1', causationId: null, policyVersion: 'v1',
            payload: {role: 'implementer', batch, session: `wt-batch-${batch}`}
        })}\n`);
    }

    async function status(sessions: readonly string[] = [], verbose = false): Promise<LaneStatusV1> {
        const before = treeSnapshot(fixture.root);
        const result = await new StatusProjection({batches: new LaneBatchEvidenceReader({observer: () => 'kavan'}),
            tmuxObserver: () => ({async listSessionNames() { return [...sessions]; }})
        }).project({cwd: fixture.controlHome, verbose, environment: {WATCHTOWER_DATA_HOME: fixture.dataHome, PATH: '/usr/bin'}});
        expect(treeSnapshot(fixture.root)).toBe(before);
        expect<unknown>(schemaErrors(result)).toEqual([]);
        return result;
    }
    const human = (result: LaneStatusV1) => renderLaneStatus(result, {noColor: true});

    it('reports two of eight accepted batches as 25% in both renderings', async () => {
        accept('B1');
        accept('B2');
        const result = await status();
        expect<unknown>(result.batchProgress).toEqual({accepted: 2, total: 8, percent: 25, derivation: 'pack-index'});
        expect<unknown>(result.batches.map(({phase}) => phase)).toEqual(
            ['accepted', 'accepted', 'ready', 'pending', 'pending', 'pending', 'pending', 'pending']);
        const output = human(result);
        expect(output).toContain('Pack progress 2/8');
        expect(output).toMatch(/│█+░+│ 25%/u);
        expect(output).toContain('ready next: B3');
        expect(output).not.toContain('"schemaVersion"');
        expect(output).not.toMatch(/\u001b/u);
    });

    it('follows one batch from dispatch to handoff to acceptance', async () => {
        dispatch('B1');
        const dispatched = await status(['wt-batch-B1', 'wt-lane-a-watch']);
        expect<unknown>(dispatched.activeBatch).toEqual({batchId: 'B1', title: 'Batch 1', phase: 'dispatched', session: 'wt-batch-B1',
            workerPresent: true, sinceEventId: 'effect-2', readyNext: []});
        expect(dispatched.batchWorkers[0].present).toBeTrue();
        expect(dispatched.health.warnings.map(({code}) => code)).not.toContain('WORKER_SESSION_MISSING');
        expect(human(dispatched)).toContain('tmux: wt-batch-B1 (alive)');
        expect(human(dispatched)).toContain('attach: tmux attach -t wt-batch-B1');

        handoff('B1');
        const handedOff = await status(['wt-batch-B1']);
        expect(handedOff.activeBatch?.phase).toBe('handoff');
        expect(handedOff.latestEvent?.eventId).toBe('handoff-1');
        expect(handedOff.health.warnings.map(({code}) => code)).not.toContain('DURABLE_EVENT_REJECTED');

        accept('B1');
        const accepted = await status();
        expect<unknown>(accepted.batches[0]).toEqual({batchId: 'B1', title: 'Batch 1', status: 'accepted', phase: 'accepted'});
        expect(accepted.batchProgress.percent).toBe(13);
        expect(accepted.activeBatch).toBeNull();
    });

    it('lists the observer agent with its phase and an exact attach target on this account', async () => {
        expect((await status()).observer).toBeNull();
        const osUser = userInfo().username;
        appendFileSync(join(laneDir, 'lane.config.env'), '\nWATCH_OBSERVER="on"\nWATCH_OBSERVER_MODEL="cheap-1"\n');
        const session = `wt-observe-${JSON.parse(readFileSync(join(laneDir, 'lane.json'), 'utf8')).slug}-${osUser}`;
        const absent = await status();
        expect<unknown>(absent.observer).toEqual({role: 'observer', session, osUser, present: false, phase: 'unknown', launch: 'managed'});
        expect(human(absent)).not.toContain('observer attach');
        writeJson(join(laneDir, 'state', 'watch-observer.json'), {schemaVersion: 1, at: new Date().toISOString(), phase: 'attention'});
        const live = await status([session]);
        expect<unknown>([live.observer?.present, live.observer?.phase]).toEqual([true, 'attention']);
        expect(human(live)).toMatch(/observer +/u);
        expect(human(live)).toContain(`tmux attach -t =${session}`);
        expect(human(live)).not.toContain('sudo');
    });

    it('omits the attach hint for a dead session and marks another account as unobservable', async () => {
        dispatch('B1');
        const dead = await status();
        expect(dead.health.warnings.map(({code}) => code)).toContain('WORKER_SESSION_MISSING');
        expect(human(dead)).not.toContain('tmux attach');

        writeJson(join(laneDir, 'coordinator', 'worker-routes.json'), {schemaVersion: 1, routes: [{batchId: 'B1',
            endpointId: 'e1', osUser: 'kavan2', cliAdapterId: 'claude-cli', model: 'opus', effort: 'high'}]});
        const foreign = await status();
        expect<unknown>(foreign.batchWorkers[0]).toEqual(jasmine.objectContaining({osUser: 'kavan2', present: null}));
        expect(human(foreign)).toContain('sudo -iu kavan2 tmux attach -t wt-batch-B1');
    });

    it('reports progress as unavailable for a missing, malformed, or mismatched index and a corrupt journal', async () => {
        const pointer = join(laneDir, 'coordinator', 'index', 'pack', 'current.json');
        const valid = JSON.parse(readFileSync(pointer, 'utf8'));
        for (const content of ['not json', '{}', JSON.stringify({...valid, packSealId: 'sha256:other'}),
            JSON.stringify({...valid, indexId: '../../../escape'})]) {
            writeFileSync(pointer, content);
            const result = await status();
            expect(result.batchProgress.derivation).withContext(content).toBe('unavailable');
            expect(result.health.warnings.map(({code}) => code)).withContext(content).toContain('PACK_INDEX_UNAVAILABLE');
            expect(human(result)).toContain('Pack progress: unavailable');
        }
        writeJson(pointer, valid);
        accept('B1');
        appendFileSync(join(laneDir, 'coordinator', 'journal', 'effect-events.jsonl'), '{"partial"');
        const corrupt = await status();
        expect(corrupt.batchProgress.accepted).toBeNull();
        expect(corrupt.health.warnings.map(({code}) => code)).toContain('EFFECT_JOURNAL_UNAVAILABLE');
    });

    it('appends diagnostics only for verbose and neutralizes control sequences in project data', async () => {
        const result = await status([], true);
        expect(human(result)).toContain('"relevantLaneCount": 1');
        expect(human(await status())).not.toContain('Diagnostics');
        const hostile = {...result, lane: {...result.lane, slug: 'lane\u001b[2J\u0007'}};
        expect(renderLaneStatus(hostile, {noColor: false})).not.toContain('\u001b[2J');
        expect(human(hostile)).not.toMatch(/[\u0007\u001b]/u);
    });
});

function schemaErrors(value: unknown): readonly string[] {
    const loaded = loadV1SchemaBundle();
    if (loaded.ok === false) return ['schema bundle unavailable'];
    const ajv = new Ajv2020({strict: false});
    ajv.addFormat('uuid', /^[0-9a-f-]{36}$/i);
    ajv.addFormat('date-time', isRfc3339DateTime);
    ajv.addSchema(loaded.bundle.schema);
    const validate = ajv.getSchema(`${loaded.bundle.id}#/$defs/laneStatus`);
    if (validate === undefined) return ['laneStatus schema missing'];
    return validate(value) === true ? [] : (validate.errors ?? []).map(({instancePath, message}) => `${instancePath} ${message}`);
}
