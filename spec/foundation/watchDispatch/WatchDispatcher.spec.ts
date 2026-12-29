/**
 * The watcher's preauthorized dispatch over real lane bytes: the accepted
 * capsule parser, `ProposalValidator`, and `EffectExecutor` all run; only the
 * lane-pinned runtime process is a double.
 */
import {chmodSync, appendFileSync, readdirSync, rmSync, symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {acquireEffectLocks, nodeEffectFileSystem} from '../../../src/foundation/effect/index.js';
import {RUNTIME_TARGET, bindingFor, resolverFor} from '../effect/support/effectFixtures.js';
import {FUTURE, PAST} from '../proposal/support/proposalFixtures.js';
import {CAPSULE, DispatchLane, LANE, ROUTE, ROUTES} from './support/watchDispatchFixture.js';

let lane: DispatchLane;
beforeEach(() => { lane = new DispatchLane(); });
afterEach(() => { lane.remove(); });

async function expectRefusal(reason: string, batchId = 'B1'): Promise<void> {
    const report = await lane.dispatch({}, batchId);
    expect([report.status, report.reason]).withContext(String(report.detail)).toEqual(['refused', reason]);
    expect(lane.phases()).toEqual([]);
    expect(lane.runner.invocations).toEqual([]);
}

describe('watcher dispatch: launch and idempotency', () => {
    it('spends the capsule through the executor and journals every phase', async () => {
        const report = await lane.dispatch();

        expect(report).toEqual({batchId: 'B1', status: 'dispatched', reason: null, detail: 'tmux session msp-batch-B1'});
        expect(lane.phases()).toEqual(['prepared', 'attempted', 'verified']);
        expect(lane.runner.invocations.map(({actionId}) => actionId)).toEqual(['effect.dispatchBatch']);
        expect(lane.runner.invocations[0].invocationEnvelope).toBeDefined();
        expect<unknown>(lane.runner.invocations[0].input).toEqual({
            schemaVersion: 1, operation: 'dispatch-worker', batchId: 'B1', session: 'msp-batch-B1', osUser: 'worker',
            cliAdapterId: 'codex-cli', model: 'gpt-test', effort: 'medium',
            checkout: lane.repo, workBrief: join(lane.repo, 'pack', 'work', 'B1.md')
        });
    });

    it('never launches a dispatched batch again, even for a new authorization', async () => {
        await lane.dispatch();
        lane.writeCapsule({}, {proposalId: 'prop-second'});
        const statuses = [(await lane.dispatch()).status, (await lane.dispatch()).status];

        expect(statuses).toEqual(['already-dispatched', 'already-dispatched']);
        expect(lane.runner.invocations.length).toBe(1);
    });

    it('retries a launch that provably failed only for a new proposal', async () => {
        lane.runner.outcome = 'not-applied';
        const failed = await lane.dispatch();
        expect([failed.status, failed.reason]).toEqual(['refused', 'EFFECT_POSTCONDITION_FAILED']);
        expect(failed.detail).toContain('WORKER_EXITED_DURING_LAUNCH');
        expect((await lane.dispatch()).reason).toBe('WATCH_DISPATCH_PREVIOUS_ATTEMPT_FAILED');
        expect(lane.runner.invocations.length).toBe(1);

        lane.runner.outcome = 'applied';
        lane.writeCapsule({}, {proposalId: 'prop-second'});
        expect((await lane.dispatch()).status).toBe('dispatched');
    });

    for (const outcome of ['cancelled', 'throws'] as const) {
        it(`leaves a launch whose runner ${outcome} uncertain and never repeats it`, async () => {
            lane.runner.outcome = outcome;
            const first = await lane.dispatch();
            expect([first.status, first.reason]).toEqual(['uncertain', 'COORDINATOR_EFFECT_UNCERTAIN']);

            lane.runner.outcome = 'applied';
            lane.writeCapsule({}, {proposalId: 'prop-second'});
            const second = await lane.dispatch();
            expect([second.status, second.reason]).toEqual(['uncertain', 'WATCH_DISPATCH_SESSION_UNKNOWN']);
            expect(lane.runner.invocations.length).toBe(1);
        });
    }
});

describe('watcher dispatch: authorization', () => {
    it('refuses without a capsule and does not author one', async () => {
        rmSync(join(lane.laneDir, CAPSULE));
        await expectRefusal('WATCH_DISPATCH_AUTHORIZATION_MISSING');
        expect(readdirSync(join(lane.laneDir, 'coordinator', 'authorizations'))).toEqual([]);
    });

    it('refuses a capsule that is malformed, linked, or writable by other users', async () => {
        const path = join(lane.laneDir, CAPSULE);
        lane.write(path, '{');
        await expectRefusal('WATCH_DISPATCH_AUTHORIZATION_INVALID');
        chmodSync(lane.laneDir, 0o755);
        lane.writeCapsule({}, {}, 0o666);
        await expectRefusal('WATCH_DISPATCH_AUTHORIZATION_INVALID');
        rmSync(path);
        symlinkSync(join(lane.laneDir, ROUTES), path);
        await expectRefusal('WATCH_DISPATCH_AUTHORIZATION_INVALID');
    });

    it('refuses a capsule whose reviewer records are absent', async () => {
        lane.writeCapsule({predecessorAcceptanceRecords: []});
        await expectRefusal('WATCH_DISPATCH_AUTHORIZATION_INVALID');
    });

    it('refuses a capsule for another batch, origin, or class', async () => {
        await expectRefusal('WATCH_DISPATCH_AUTHORIZATION_MISMATCH', 'B2');
        lane.writeCapsule({origin: 'operator', decisionClass: 'D1'});
        await expectRefusal('WATCH_DISPATCH_AUTHORIZATION_MISMATCH');
        lane.writeCapsule({origin: 'M0-system', decisionClass: 'D1'});
        await expectRefusal('WATCH_DISPATCH_AUTHORIZATION_MISMATCH');
    });

    it('judges expiry against the clock, not the recorded time', async () => {
        lane.writeCapsule({}, {expiresAt: PAST});
        await expectRefusal('PROPOSAL_EXPIRED');
    });

    it('refuses a capsule replaced after it was judged, before any journal record', async () => {
        const report = await lane.dispatch({runtime: {
            target: () => RUNTIME_TARGET, accepts: () => true,
            actions: () => { lane.writeCapsule({}, {proposalId: 'prop-swapped'}); return resolverFor(bindingFor('dispatch-batch')); }
        }});
        expect([report.status, report.reason]).toEqual(['refused', 'EFFECT_STATE_CHANGED']);
        expect(lane.phases()).toEqual([]);
        expect(lane.runner.invocations).toEqual([]);
    });
});

describe('watcher dispatch: worker route and runtime', () => {
    it('refuses a missing, duplicated, or unlisted route', async () => {
        lane.writeRoutes([ROUTE, ROUTE]);
        await expectRefusal('WATCH_DISPATCH_ROUTE_INVALID');
        lane.writeRoutes([{...ROUTE, batchId: 'B2'}]);
        await expectRefusal('WATCH_DISPATCH_ROUTE_MISSING');
        rmSync(join(lane.laneDir, ROUTES));
        await expectRefusal('WATCH_DISPATCH_ROUTE_MISSING');
    });

    it('refuses values outside the closed route contract', async () => {
        const invalid = [
            {command: 'rm -rf /'}, {osUser: 'root'}, {osUser: '-u'}, {osUser: 'a b'}, {cliAdapterId: 'bash'},
            {model: '--dangerously-skip-permissions'}, {model: 'm;id'}, {model: '$(id)'}, {effort: 'extreme'}
        ];
        for (const override of invalid) {
            lane.writeRoutes([{...ROUTE, ...override}]);
            await expectRefusal('WATCH_DISPATCH_ROUTE_INVALID');
        }
        for (const path of ['', 'coordinator', 'coordinator/authorizations']) chmodSync(join(lane.laneDir, path), 0o755);
        lane.writeRoutes([ROUTE], 0o666);
        await expectRefusal('WATCH_DISPATCH_ROUTE_INVALID');
    });

    it('refuses an endpoint the capsule does not admit', async () => {
        lane.writeRoutes([{...ROUTE, endpointId: 'ep-9'}]);
        await expectRefusal('WATCH_DISPATCH_ENDPOINT_NOT_ADMITTED');
        lane.writeRoutes([ROUTE]);
        lane.writeCapsule({endpointState: []});
        await expectRefusal('WATCH_DISPATCH_ENDPOINT_NOT_ADMITTED');
    });

    it('refuses before the lock when the pinned runtime cannot launch a worker', async () => {
        const report = await lane.dispatch({runtime: {
            target: () => RUNTIME_TARGET, actions: () => resolverFor(bindingFor('dispatch-batch')), accepts: () => false
        }});
        expect(report.reason).toBe('WATCH_DISPATCH_RUNTIME_UNSUPPORTED');
        expect(lane.phases()).toEqual([]);
    });
});

describe('watcher dispatch: live lane state', () => {
    const queue = (fields: Record<string, unknown>) => lane.write(join(lane.laneDir, 'coordinator', 'queue.json'), JSON.stringify({
        schemaVersion: 1, laneId: LANE, nextSequenceNumber: 2, entries: [], holds: [], activeCycleId: null,
        reservations: [], projectionRevision: 1, ...fields
    }));

    it('honours a scoped hold the capsule does not know, until it expires', async () => {
        const holds = (expiresAt: string) => lane.write(join(lane.laneDir, 'coordinator', 'holds', 'holds.json'), JSON.stringify({
            schemaVersion: 1, laneId: LANE, projectionRevision: 1,
            holds: [{holdId: 'h1', scope: ['B1'], reason: 'safety', origin: 'operator', createdAt: PAST, expiresAt}]
        }));
        holds(FUTURE);
        await expectRefusal('PROPOSAL_CLAIM_CONFLICT');
        holds(PAST);
        expect((await lane.dispatch()).status).toBe('dispatched');
    });

    it('honours a lane-wide blocker hold', async () => {
        queue({holds: [{blockerId: 'x', scope: 'lane', batchIds: [], recordedAt: PAST}]});
        await expectRefusal('PROPOSAL_CLAIM_CONFLICT');
    });

    it('lets an unhandled safety escalation go first', async () => {
        queue({entries: [{triggerId: 't1', sequenceNumber: 1, enqueuedAt: PAST, trigger: {
            schemaVersion: 1, triggerId: 't1', cycleId: 'c1', eventId: 'e1', eventType: 'blocked', eventSequence: 0,
            triggerClass: 'safety-escalation', decisionClass: 'D3', batchId: null, laneId: LANE, correlationId: 'k',
            packRevision: 'seal-1', enqueuedAt: PAST, priorUncertainCycleId: null
        }}]});
        await expectRefusal('PROPOSAL_CLAIM_CONFLICT');
    });

    it('refuses while a dispatched, unaccepted batch holds overlapping claims', async () => {
        await lane.dispatch();
        lane.writeRoutes([{...ROUTE, batchId: 'B2'}]);
        lane.writeCapsule({laneState: {
            snapshotDigest: `sha256:${'a'.repeat(64)}`, batches: {B2: {batchId: 'B2', status: 'pending'}}
        }}, {body: {batchId: 'B2'}, proposalId: 'prop-b2'});
        const report = await lane.dispatch({}, 'B2');
        expect([report.status, report.reason]).toEqual(['refused', 'PROPOSAL_CLAIM_CONFLICT']);
        expect(report.detail).toContain('dispatch:B1');
        expect(lane.runner.invocations.length).toBe(1);
    });

    it('refuses a batch the capsule does not record as pending', async () => {
        lane.writeCapsule({laneState: {snapshotDigest: `sha256:${'a'.repeat(64)}`, batches: {}}});
        await expectRefusal('PROPOSAL_PRECONDITION_FAILED');
    });

    it('refuses when the lane lock is held and leaves the journal empty', async () => {
        const held = acquireEffectLocks(lane.laneDir, ['lane'], nodeEffectFileSystem);
        const report = await lane.dispatch();
        held.release();
        expect(report.status).toBe('refused');
        expect(lane.phases()).toEqual([]);
        expect((await lane.dispatch()).status).toBe('dispatched');
    });
});

describe('watcher dispatch: baseline drift', () => {
    it('refuses a changed pack file', async () => {
        appendFileSync(lane.packFile('work/B1.md'), 'more scope\n');
        await expectRefusal('WATCH_DISPATCH_BASELINE_DRIFT');
    });

    it('refuses claimed sources changed outside accepted work, committed or not', async () => {
        appendFileSync(join(lane.repo, 'src', 'app.ts'), '// edit\n');
        await expectRefusal('WATCH_DISPATCH_BASELINE_DRIFT');
        lane.commit('unreviewed');
        await expectRefusal('WATCH_DISPATCH_BASELINE_DRIFT');
    });

    it('refuses when the baseline cannot be compared', async () => {
        lane.write(join(lane.repo, '.git', 'HEAD'), 'broken\n');
        await expectRefusal('WATCH_DISPATCH_BASELINE_DRIFT');
    });

    it('ignores changes outside the batch claims', async () => {
        lane.write(join(lane.repo, 'notes.md'), 'unrelated\n');
        lane.commit('notes');
        expect((await lane.dispatch()).status).toBe('dispatched');
    });
});
