/** The whole pass: a reviewer accepts B1, and the watcher starts B2 by itself. */
import type {AdvanceCode} from '../../../src/foundation/task/watch/advance/laneAdvanceContracts.js';
import {renderWatchTick} from '../../../src/foundation/task/watch/watchMechanicalContracts.js';
import {CAPSULE, ROUTES} from '../watchDispatch/support/watchDispatchFixture.js';
import {AdvanceLane, POLICY, REVIEWERS, clearPause, writePause} from './support/advanceLane.js';

describe('lane auto-advance', () => {
    let lane: AdvanceLane;
    beforeEach(() => { lane = new AdvanceLane(); });
    afterEach(() => { lane.remove(); });

    const launches = () => lane.accept.lane.runner.invocations.length;
    async function expectHeld(code: AdvanceCode, reason: string) {
        lane.acceptFirst();
        const {advance, dispatch, deferred} = await lane.run();
        expect([advance?.outcome, advance?.codes, advance?.reason]).withContext(advance?.detail ?? '').toEqual(['held', [code], reason]);
        expect([dispatch, launches(), lane.authorizes()]).toEqual([null, 0, null]);
        expect(deferred).toEqual(['WATCHER_DISPATCH_DEFERRED']);
        return advance;
    }

    it('authorizes, routes, and dispatches the batch an accept unlocked, in the same pass', async () => {
        lane.acceptFirst();
        const report = await lane.run();

        expect(report.failures).toEqual([]);
        expect(report.accepts.map(({status}) => status)).toEqual(['accepted']);
        expect(report.dispatch).withContext(JSON.stringify(report)).toEqual(jasmine.objectContaining({batchId: 'B2', status: 'dispatched'}));
        expect(report.advance).toEqual(jasmine.objectContaining({
            outcome: 'dispatched', batchId: 'B2', codes: ['LIFECYCLE_ADVANCE_OK'], routes: {implementer: 'model-plan', reviewer: 'model-plan'}
        }));
        expect(report.advance?.authorization?.status).toBe('written');
        expect([lane.authorizes(), lane.routed(ROUTES), lane.routed(REVIEWERS)]).toEqual(['B2', ['B2:worker'], ['B2:reviewer']]);
        expect(lane.accept.journal().slice(-3)).toEqual(['dispatch-batch:prepared', 'dispatch-batch:attempted', 'dispatch-batch:verified']);
        expect(renderWatchTick(1, report)[0]).toContain('"advance":{"batchId":"B2"');

        const next = await lane.run();
        expect([next.advance?.outcome, next.advance?.codes, launches()]).toEqual(['idle', [], 1]);
    });

    it('changes nothing while it is off, and an operator capsule is still spent', async () => {
        lane.settings = {};
        lane.acceptFirst();
        const report = await lane.run();
        expect([report.advance, report.dispatch?.reason, lane.authorizes()]).toEqual([undefined, 'WATCH_DISPATCH_AUTHORIZATION_MISSING', null]);
        lane.settings = {WATCH_LANE_AUTO_ADVANCE: 'on', WATCH_LANE_AUTO_DISPATCH: 'off'};
        await lane.run();
        lane.settings = {};
        expect((await lane.run()).dispatch?.status).toBe('dispatched');
    });

    it('leaves the first launch of a pack to the operator', async () => {
        const report = await lane.advance().prepare({polled: true, accepts: [], ready: {...lane.ready(), classification: 'unique', candidateBatchIds: ['B1']}});
        expect([report.report?.reason, report.mayDispatch, lane.authorizes()]).toEqual(['ADVANCE_NO_ACCEPTED_BATCH', true, null]);
    });

    it('holds authorization and launch while paused, and continues after a resume', async () => {
        writePause(lane);
        const advance = await expectHeld('LIFECYCLE_ADVANCE_PAUSED', 'ADVANCE_PAUSED');
        expect(advance?.paused).toEqual({reason: 'lunch', at: '2026-08-08T00:00:00Z'});
        clearPause(lane);
        expect((await lane.run()).dispatch?.status).toBe('dispatched');
    });

    it('treats an unreadable pause file as a pause', async () => {
        writePause(lane, '{');
        await expectHeld('LIFECYCLE_ADVANCE_PAUSED', 'ADVANCE_PAUSED');
    });

    it('launches nothing when the pause arrives while the authorization is written', async () => {
        lane.afterAuthorize = () => { writePause(lane); };
        lane.acceptFirst();
        const report = await lane.run();
        expect([report.advance?.reason, report.dispatch, launches()]).toEqual(['ADVANCE_PAUSED', null, 0]);
    });

    it('refuses what the operator command would refuse', async () => {
        lane.write(POLICY, lane.policy({projectionAcceptancePath: 'acceptance/index.json'}));
        await expectHeld('LIFECYCLE_ADVANCE_AUTHORIZE_FAILED', 'DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID');
        expect(lane.routed(ROUTES)).toEqual([]);
    });

    it('names a missing, incomplete, unusable, or reserving policy', async () => {
        const cases: readonly (readonly [unknown, string])[] = [
            ['{', 'ADVANCE_POLICY_INVALID'], [lane.policy({endpoints: []}), 'ADVANCE_POLICY_INCOMPLETE'],
            [lane.policy({indexAcceptancePath: '../outside.json'}), 'ADVANCE_POLICY_INVALID'], [lane.policy({extra: 1}), 'ADVANCE_POLICY_INVALID'],
            [lane.policy({manualBatchIds: ['B2']}), 'ADVANCE_BATCH_MANUAL'], [lane.policy({endpoints: [{endpointId: 'other', capacityPoolId: 'p'}]}), 'WATCH_DISPATCH_ENDPOINT_NOT_ADMITTED']
        ];
        lane.acceptFirst();
        for (const [policy, reason] of cases) {
            lane.write(POLICY, policy);
            const {advance, dispatch} = await lane.run();
            expect([advance?.codes, advance?.reason, dispatch]).withContext(reason).toEqual([['LIFECYCLE_ADVANCE_AUTHORIZE_FAILED'], reason, null]);
        }
        expect([launches(), lane.authorizes()]).toEqual([0, null]);
    });

    it('does not launch a batch without a planned route', async () => {
        lane.write('model-plan.md', '# Plan\n');
        await expectHeld('LIFECYCLE_ADVANCE_ROUTE_UNPLANNED', 'ADVANCE_ROUTE_UNPLANNED');
    });

    it('applies the drift policy, and never dispatches over drift', async () => {
        lane.drift = 'The accepted pack file x is missing or changed.';
        lane.settings = {WATCH_LANE_AUTO_ADVANCE: 'on', WATCH_LANE_PACK_DRIFT_POLICY: 'block'};
        await expectHeld('LIFECYCLE_ADVANCE_PACK_DRIFT', 'ADVANCE_PACK_DRIFT');
        lane.accept.lane.write(lane.accept.lane.packFile('work/B2.md'), 'changed\n');
        lane.settings = {WATCH_LANE_AUTO_ADVANCE: 'on'};
        const {advance} = await lane.run();
        expect([advance?.codes, advance?.reason, advance?.warnings]).toEqual([['LIFECYCLE_ADVANCE_PACK_DRIFT'], 'WATCH_DISPATCH_BASELINE_DRIFT', [lane.drift]]);
        expect(launches()).toBe(0);
    });

    it('never authorizes a launch again after one failed', async () => {
        lane.acceptFirst();
        lane.phases('B2', ['prepared', 'attempted', 'failed']);
        const {advance} = await lane.run();
        expect([advance?.codes, advance?.reason, lane.authorizes()]).toEqual([['LIFECYCLE_ADVANCE_AUTHORIZE_FAILED'], 'ADVANCE_PREVIOUS_LAUNCH_FAILED', null]);
    });

    it('prepares without launching when automatic dispatch is off, and keeps a standing capsule', async () => {
        lane.settings = {WATCH_LANE_AUTO_ADVANCE: 'on', WATCH_LANE_AUTO_DISPATCH: 'off'};
        lane.acceptFirst();
        const first = await lane.run();
        const capsule = lane.read(CAPSULE);
        const second = await lane.run();
        expect([first, second].map(({advance}) => [advance?.outcome, advance?.authorization?.status])).toEqual([['prepared', 'written'], ['prepared', 'kept']]);
        expect([lane.read(CAPSULE) === capsule, launches()]).toEqual([true, 0]);
    });

    it('holds everything on an unusable setting', async () => {
        lane.settings = {WATCH_LANE_AUTO_ADVANCE: 'yes'};
        await expectHeld('LIFECYCLE_ADVANCE_AUTHORIZE_FAILED', 'ADVANCE_CONFIG_INVALID');
        lane.settings = {WATCH_LANE_AUTO_CLOSE_WORKERS: 'on'};
        expect((await lane.run()).advance?.reason).toBe('ADVANCE_CONFIG_INVALID');
    });

    it('writes nothing in a dry run', async () => {
        lane.settings = {WATCH_LANE_AUTO_ADVANCE: 'on', WATCH_LANE_AUTO_DISPATCH: 'off', WATCH_LANE_AUTO_AUTHORIZE: 'off', WATCH_LANE_AUTO_ROUTES: 'off'};
        lane.acceptFirst();
        await lane.run();
        lane.settings = {WATCH_LANE_AUTO_ADVANCE: 'on'};
        const {report} = await lane.advance(false).prepare({polled: true, ready: lane.ready(), accepts: []});
        expect([report?.outcome, report?.authorization?.status, lane.authorizes(), lane.routed(ROUTES)]).toEqual(['prepared', 'would-write', null, []]);
    });
});
