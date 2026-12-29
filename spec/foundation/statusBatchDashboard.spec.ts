/** Phase, active-batch, and worker derivation over in-memory journals: every rule without I/O. */
import type {DispatchEdge} from '../../src/contracts/watchDispatchEdges.js';
import type {EffectJournalRecord, EffectPhase} from '../../src/contracts/effects.js';
import type {StatusWarningCode, WorkerEventRecord} from '../../src/contracts/index.js';
import {StatusBatchDashboard} from '../../src/foundation/status/StatusBatchDashboard.js';
import {reviewSessionName} from '../../src/foundation/status/statusBatchEvidence.js';
import {StatusEventProjection, type StatusBatchEvidence} from '../../src/foundation/status/index.js';
import type {StatusLane} from '../../src/foundation/status/statusLaneTypes.js';

const LANE_ID = '11111111-1111-4111-8111-111111111111';
const LANE = {laneId: LANE_ID, laneDir: '/lane'} as StatusLane;
const at = (minute: number) => `2026-08-01T10:${String(minute).padStart(2, '0')}:00.000Z`;

/** `B2` depends on `B1`, and so on. */
function graph(count: number): NonNullable<StatusBatchEvidence['graph']> {
    const ids = Array.from({length: count}, (_unused, index) => `B${index + 1}`);
    return {
        batchIndex: ids.map(id => ({id, title: `Title ${id}`, primaryRepository: 'main', workBrief: 'w', reviewBrief: 'r',
            implementationReasoning: 'R1', reviewReasoning: 'R1', workload: 'small'})),
        dependencies: ids.slice(1).map((batchId, index) => ({batchId, dependsOnBatchId: ids[index]})),
        repositoryClaims: []
    };
}

function effect(name: 'dispatch-batch' | 'record-acceptance', batchId: string, phase: EffectPhase, minute: number,
    key = `${name}:${batchId}`): EffectJournalRecord {
    return {schemaVersion: 1, eventId: `effect-${name}-${batchId}-${phase}-${minute}`, type: 't', sequence: minute, at: at(minute),
        laneId: LANE_ID, producer: 'p', correlationId: 'c', causationId: null, policyVersion: 'v1',
        payload: {phase, effect: name, actionId: 'a', idempotencyKey: key, preconditionDigest: 'd', targetIds: [batchId], outcome: 'o'}};
}

function worker(type: string, role: 'implementer' | 'reviewer', batch: string, minute: number, session = `wt-batch-${batch}`): WorkerEventRecord {
    return {schemaVersion: 1, eventId: `worker-${minute}`, type, sequence: minute, at: at(minute), laneId: LANE_ID,
        producer: 'p', correlationId: 'c', causationId: null, policyVersion: 'v1', payload: {role, batch, session}};
}

interface Scenario {
    readonly evidence?: Partial<StatusBatchEvidence>;
    readonly events?: readonly WorkerEventRecord[];
    readonly sessions?: readonly string[] | null;
    readonly declared?: string;
    readonly edges?: readonly DispatchEdge[];
}

async function run({evidence = {}, events = [], sessions = [], declared, edges = []}: Scenario) {
    const warnings: StatusWarningCode[] = [];
    const full = {graph: graph(3), effects: [], osUsers: new Map<string, string>(), observer: 'kavan', ...evidence};
    const result = await new StatusBatchDashboard({async read() { return full; }}).project(
        {lane: LANE, prefix: 'wt', declaredBatch: declared ?? null, events, sessionNames: sessions, edges}, warnings);
    return {...result, warnings};
}

const launched = (batchId: string, minute = 1) => [
    effect('dispatch-batch', batchId, 'attempted', minute), effect('dispatch-batch', batchId, 'verified', minute + 1)
];

describe('status batch phases', () => {
    it('separates ready batches from batches with unaccepted dependencies', async () => {
        const {batches, activeBatch, warnings} = await run({});
        expect<unknown>(batches.map(({phase}) => phase)).toEqual(['ready', 'pending', 'pending']);
        expect(activeBatch).toBeNull();
        expect<unknown>(warnings).toEqual([]);
    });

    it('follows a batch from dispatch through handoff, review, and acceptance', async () => {
        const steps: ReadonlyArray<readonly [string, readonly WorkerEventRecord[], readonly EffectJournalRecord[]]> = [
            ['dispatched', [], []],
            ['handoff', [worker('handoff', 'implementer', 'B1', 3)], []],
            ['review', [worker('handoff', 'implementer', 'B1', 3), worker('reject', 'reviewer', 'B1', 4, 'review-1')], []],
            ['handoff', [worker('reject', 'reviewer', 'B1', 4, 'review-1'), worker('handoff', 'implementer', 'B1', 5)], []],
            ['review', [worker('accept', 'reviewer', 'B1', 6, 'review-1')], [effect('record-acceptance', 'B1', 'attempted', 7)]],
            ['accepted', [worker('accept', 'reviewer', 'B1', 6, 'review-1')], [effect('record-acceptance', 'B1', 'verified', 8)]]
        ];
        for (const [phase, events, effects] of steps) {
            const result = await run({events, evidence: {effects: [...launched('B1'), ...effects]}});
            expect(result.batches[0].phase).toBe(phase as never);
            expect(result.batchProgress.accepted).toBe(phase === 'accepted' ? 1 : 0);
            expect(result.batches[1].phase).withContext(phase).toBe(phase === 'accepted' ? 'ready' : 'pending');
        }
    });

    it('reports a blocked worker and drops an event that predates the governing launch', async () => {
        const events = [worker('blocked', 'implementer', 'B1', 3)];
        expect((await run({events, evidence: {effects: launched('B1')}})).activeBatch?.phase).toBe('blocked');
        expect((await run({events, evidence: {effects: launched('B1', 5)}})).activeBatch?.phase).toBe('dispatched');
    });

    it('keeps an unresolved launch visible without calling it dispatched', async () => {
        const {batches, activeBatch, batchWorkers, warnings} = await run({evidence: {effects: [
            ...launched('B1'), effect('dispatch-batch', 'B1', 'uncertain', 4, 'retry')
        ]}});
        expect(batches[0].phase).toBe('ready');
        expect(activeBatch?.batchId).toBe('B1');
        expect<unknown>(activeBatch?.readyNext).toEqual([]);
        expect(batchWorkers[0].dispatchPhase).toBe('uncertain');
        expect<unknown>(warnings).toEqual(['DISPATCH_UNRESOLVED']);
    });

    it('rounds progress and never divides by an empty pack', async () => {
        const accepted = (id: string, minute: number) => effect('record-acceptance', id, 'verified', minute);
        expect((await run({evidence: {effects: [accepted('B1', 1)]}})).batchProgress.percent).toBe(33);
        expect((await run({evidence: {effects: [accepted('B1', 1), accepted('B2', 2)]}})).batchProgress.percent).toBe(67);
        expect<unknown>((await run({evidence: {graph: graph(0)}})).batchProgress).toEqual(
            {accepted: 0, total: 0, percent: 0, derivation: 'pack-index'});
    });
});

describe('status active batch', () => {
    const effects = [...launched('B1', 1), ...launched('B2', 5)];

    it('prefers the declared in-flight batch, then the most recent one', async () => {
        expect((await run({evidence: {effects}, declared: 'B1'})).activeBatch?.batchId).toBe('B1');
        expect((await run({evidence: {effects}})).activeBatch?.batchId).toBe('B2');
    });

    it('lets journaled work outrank an idle declaration and ignores an accepted one', async () => {
        expect((await run({evidence: {effects: launched('B1')}, declared: 'B3'})).activeBatch?.batchId).toBe('B1');
        expect((await run({declared: 'B3'})).activeBatch?.phase).toBe('pending');
        expect((await run({declared: 'B1', evidence: {effects: [effect('record-acceptance', 'B1', 'verified', 1)]}})).activeBatch)
            .toBeNull();
    });
});

describe('status batch workers', () => {
    it('lists live and launched sessions of this lane only', async () => {
        const {batchWorkers, activeBatch, warnings} = await run({evidence: {effects: launched('B1')},
            sessions: ['wt-batch-B1', 'wt-batch-B9', 'other-batch-B2', 'wt-lane-a-watch']});
        expect<unknown>(batchWorkers).toEqual([{batchId: 'B1', session: 'wt-batch-B1', role: 'implementer', phase: 'dispatched',
            dispatchPhase: 'verified', osUser: null, present: true, guarded: false, guardSince: null, guardStatus: null, dispatchEdgeId: null}]);
        expect(activeBatch?.workerPresent).toBeTrue();
        expect<unknown>(warnings).toEqual([]);
    });

    it('lists independent reviewer sessions matching prefix-review-batch-account', async () => {
        const events = [worker('handoff', 'implementer', 'B1', 2, 'impl-1')];
        const {batchWorkers, activeBatch} = await run({evidence: {effects: launched('B1', 1)}, events,
            sessions: ['wt-batch-B1', 'wt-review-B1-reviewer']});
        expect(batchWorkers.map(({role, session}) => [role, session])).toEqual([
            ['implementer', 'wt-batch-B1'], ['reviewer', 'wt-review-B1-reviewer']
        ]);
        expect(activeBatch?.phase).toBe('handoff');
        expect(activeBatch?.session).toBe('wt-review-B1-reviewer');
    });

    it('shows the reviewer of the latest handoff before one left from an earlier handoff', async () => {
        const handoff = worker('handoff', 'implementer', 'B1', 4, 'impl-1');
        const current = reviewSessionName('wt', 'B1', 'rev-1', handoff.eventId);
        const {batchWorkers, activeBatch} = await run({evidence: {effects: launched('B1', 1)}, events: [handoff],
            sessions: ['wt-batch-B1', 'wt-review-B1-rev-1', current]});
        expect(batchWorkers.slice(1).map(({session, osUser}) => [session, osUser])).toEqual([[current, 'rev-1'], ['wt-review-B1-rev-1', 'rev-1']]);
        expect(activeBatch?.session).toBe(current);
    });

    it('shows who is still guarded, and only for the session that was launched', async () => {
        const edge: DispatchEdge = {
            schemaVersion: 1, edgeId: 'edge-0123456789abcdef', laneId: LANE_ID, kind: 'implementer-dispatch', dispatcherRef: 'watch-mechanical',
            downstream: {role: 'implementer', batchId: 'B1', session: 'wt-batch-B1', osUser: 'w'}, dispatchedAt: at(1), guardSince: at(2),
            causationId: 'e', guardStatus: 'attention', releasedAt: null, releaseReason: null
        };
        const guard = async (edges: readonly DispatchEdge[]) => {
            const [{guarded, guardSince, guardStatus}] = (await run({evidence: {effects: launched('B1')}, edges})).batchWorkers;
            return [guarded, guardSince, guardStatus];
        };
        expect<unknown>(await guard([edge])).toEqual([true, at(2), 'attention']);
        expect<unknown>(await guard([edge, {...edge, guardStatus: 'released'}])).toEqual([false, null, 'released']);
        expect<unknown>(await guard([{...edge, downstream: {...edge.downstream, session: 'old-batch-B1'}}])).toEqual([false, null, null]);
    });

    it('keeps an accepted batch only while its session lingers', async () => {
        const effects = [...launched('B1'), effect('record-acceptance', 'B1', 'verified', 3)];
        expect<unknown>((await run({evidence: {effects}})).batchWorkers).toEqual([]);
        expect((await run({evidence: {effects}, sessions: ['wt-batch-B1']})).batchWorkers[0].phase).toBe('accepted');
    });

    it('warns when a dispatched worker is gone, and says unknown when it cannot look', async () => {
        const evidence = {effects: launched('B1')};
        const gone = await run({evidence});
        expect(gone.activeBatch?.workerPresent).toBeFalse();
        expect<unknown>(gone.warnings).toEqual(['WORKER_SESSION_MISSING']);
        const noTmux = await run({evidence, sessions: null});
        expect(noTmux.activeBatch?.workerPresent).toBeNull();
        expect<unknown>(noTmux.warnings).toEqual([]);
        const foreign = await run({evidence: {...evidence, osUsers: new Map([['B1', 'kavan2']])}});
        expect(foreign.batchWorkers[0].present).toBeNull();
        expect<unknown>(foreign.warnings).toEqual(['TMUX_OBSERVATION_PARTIAL']);
    });
});

describe('status batch evidence gaps', () => {
    it('never invents a total without an index, but still shows journaled work', async () => {
        const result = await run({evidence: {graph: null, effects: launched('B1')}, sessions: ['wt-batch-B1', 'wt-batch-B7']});
        expect<unknown>(result.batchProgress).toEqual({accepted: null, total: null, percent: null, derivation: 'unavailable'});
        expect<unknown>(result.batches).toEqual([]);
        expect<unknown>(result.activeBatch).toEqual(jasmine.objectContaining({batchId: 'B1', title: null, phase: 'dispatched'}));
        expect<unknown>(result.batchWorkers.map(({batchId, phase}) => [batchId, phase])).toEqual([['B1', 'dispatched'], ['B7', null]]);
        expect<unknown>(result.warnings).toEqual(['PACK_INDEX_UNAVAILABLE']);
    });

    it('withholds every phase when acceptance history is unreadable', async () => {
        const result = await run({evidence: {effects: null}, events: [worker('accept', 'reviewer', 'B1', 1, 'review-1')]});
        expect(result.batchProgress.derivation).toBe('unavailable');
        expect<unknown>(result.batches).toEqual([]);
        expect(result.activeBatch).toBeNull();
        expect<unknown>(result.warnings).toEqual(['EFFECT_JOURNAL_UNAVAILABLE']);
    });
});

describe('status batch-session event qualification', () => {
    const expected = {watcher: 'wt-lane-a-watch', workers: {implementer: 'wt-lane-a-implementer', reviewer: 'wt-lane-a-reviewer'}};
    const qualified = (records: readonly WorkerEventRecord[]) =>
        new StatusEventProjection().project(records, LANE_ID, expected, [], 'wt').qualified.map(({eventId}) => eventId);

    it('admits the launched implementer session and an independent reviewer', () => {
        expect(qualified([worker('handoff', 'implementer', 'B1', 1), worker('accept', 'reviewer', 'B1', 2, 'review-1')]))
            .toEqual(['worker-1', 'worker-2']);
    });

    it('rejects a foreign implementer and any reviewer that implemented the batch', () => {
        expect(qualified([
            worker('handoff', 'implementer', 'B1', 1, 'wt-batch-B2'), worker('accept', 'reviewer', 'B1', 2, 'wt-batch-B1'),
            worker('accept', 'reviewer', 'B1', 3, 'wt-lane-a-implementer'), worker('accept', 'reviewer', 'B1', 4, 'wt-batch-B2')
        ])).toEqual([]);
    });
});
