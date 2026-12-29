/** Pause and "dispatch off" bind at the moment of a write or launch, not only when a pass begins. */
import {execFileSync} from 'node:child_process';
import {chmodSync, linkSync, renameSync, rmSync, symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {acquireEffectLocks, nodeEffectFileSystem} from '../../../src/foundation/effect/index.js';
import {clearAdvancePause, readAdvancePause, withQuietLane, writeAdvancePause} from '../../../src/foundation/task/watch/advance/advancePause.js';
import {readOwnedLaneFile} from '../../../src/foundation/task/watch/dispatch/ownedLaneFile.js';
import {ROUTES} from '../watchDispatch/support/watchDispatchFixture.js';
import {AdvanceLane, ON, POLICY, clearPause, writePause} from './support/advanceLane.js';

const ENDPOINT = {endpointId: 'ep-1', osUser: 'worker', cliAdapterId: 'codex-cli', model: 'gpt-test', effort: 'medium'};
const NO_DISPATCH = {WATCH_LANE_AUTO_ADVANCE: 'on', WATCH_LANE_AUTO_DISPATCH: 'off'};

describe('lane advance launch gate', () => {
    let lane: AdvanceLane;
    beforeEach(() => { lane = new AdvanceLane(); });
    afterEach(() => { lane.remove(); });
    const launches = () => lane.accept.lane.runner.invocations.length;

    it('writes no authority when the pause arrives while the acceptance records are read', async () => {
        lane.beforeAuthorize = () => { writePause(lane); };
        lane.acceptFirst();
        const {advance, dispatch} = await lane.run();
        expect([advance?.reason, advance?.codes, dispatch, launches()]).toEqual(['ADVANCE_PAUSED', ['LIFECYCLE_ADVANCE_PAUSED'], null, 0]);
        expect([lane.authorizes(), lane.routed(ROUTES)]).toEqual([null, []]);
    });

    it('writes no authority under a policy that changed while it was judged', async () => {
        lane.afterAuthorize = () => { lane.write(POLICY, lane.policy({manualBatchIds: ['B2']})); };
        lane.acceptFirst();
        const {advance} = await lane.run();
        expect([advance?.reason, lane.authorizes(), launches()]).toEqual(['ADVANCE_POLICY_CHANGED', null, 0]);
    });

    it('launches and journals nothing when the pause arrives during the dispatcher\'s own checks', async () => {
        lane.duringDispatch = () => { writePause(lane); };
        lane.acceptFirst();
        const {dispatch} = await lane.run();
        expect([dispatch?.status, dispatch?.reason, launches()]).toEqual(['refused', 'ADVANCE_PAUSED', 0]);
        expect(lane.accept.journal().filter((entry) => entry.startsWith('dispatch-batch')).length).toBe(3);
        lane.duringDispatch = () => undefined;
        clearPause(lane);
        expect((await lane.run()).dispatch?.status).toBe('dispatched');
    });

    it('launches nothing when dispatch is turned off during the dispatcher\'s own checks', async () => {
        lane.duringDispatch = () => { lane.settings = NO_DISPATCH; };
        lane.acceptFirst();
        const {dispatch} = await lane.run();
        expect([dispatch?.reason, launches()]).toEqual(['ADVANCE_DISPATCH_OFF', 0]);
    });

    it('launches nothing when a concurrent acceptance makes a second batch ready', async () => {
        lane.addSecondLine();
        lane.duringDispatch = () => { lane.acceptElsewhere('B3'); };
        lane.acceptFirst();
        const {ready, dispatch, advance} = await lane.run();
        expect([ready?.candidateBatchIds, dispatch?.reason, launches()]).toEqual([['B2'], 'WATCH_DISPATCH_READY_SET_CHANGED', 0]);
        // Nobody has to act on it: the next pass sees two candidates and leaves the choice to a person.
        expect(advance?.codes).toEqual([]);
        expect((await lane.run()).ready?.candidateBatchIds).toEqual(['B2', 'B4']);
        expect(launches()).toBe(0);
    });

    it('writes no authority for a batch that stopped being the one candidate', async () => {
        lane.addSecondLine();
        lane.afterAuthorize = () => { lane.acceptElsewhere('B3'); };
        lane.acceptFirst();
        const {advance} = await lane.run();
        expect([advance?.reason, lane.authorizes(), lane.routed(ROUTES), launches()]).toEqual(['WATCH_DISPATCH_READY_SET_CHANGED', null, [], 0]);
    });

    it('writes no authority when one of its settings is turned off while the evidence is read', async () => {
        lane.acceptFirst();
        for (const key of ['WATCH_LANE_AUTO_ADVANCE', 'WATCH_LANE_AUTO_AUTHORIZE', 'WATCH_LANE_AUTO_ROUTES']) {
            lane.settings = ON;
            lane.afterAuthorize = () => { lane.settings = {...ON, [key]: 'off'}; };
            const {advance} = await lane.run();
            expect([advance?.reason, advance?.codes, lane.authorizes(), lane.routed(ROUTES), launches()])
                .withContext(key).toEqual(['ADVANCE_STATE_CHANGED', [], null, [], 0]);
        }
    });

    it('merges no route beside a standing authorization after its setting was turned off', async () => {
        lane.settings = NO_DISPATCH;
        lane.acceptFirst();
        await lane.run();
        rmSync(join(lane.laneDir, ROUTES));
        // The authorizer is composed after the stage read its settings and before the routes are written.
        lane.beforeAuthorize = () => { lane.settings = {...NO_DISPATCH, WATCH_LANE_AUTO_ROUTES: 'off'}; };
        expect([(await lane.run()).advance?.reason, lane.routed(ROUTES)]).toEqual(['ADVANCE_STATE_CHANGED', []]);
    });

    it('launches nothing when the route changes during the dispatcher\'s own checks', async () => {
        lane.write('coordinator/endpoints.json', {schemaVersion: 1, endpoints: [{...ENDPOINT, account: 'impl-a', planModel: 'Codex Luna medium'}]});
        lane.write('coordinator/watch-auto-review.json', {schemaVersion: 1, enabled: false});
        let edit = (): void => { lane.write('coordinator/endpoints.json', {schemaVersion: 1, endpoints: [{...ENDPOINT, model: 'other', account: 'a', planModel: 'p'}]}); };
        lane.bindingsRead = () => { edit(); };
        lane.acceptFirst();
        expect((await lane.run()).dispatch?.reason).toBe('WATCH_DISPATCH_ROUTE_PROFILE_MISMATCH');
        rmSync(join(lane.laneDir, 'coordinator/endpoints.json'));
        edit = () => { lane.write(ROUTES, {schemaVersion: 1, routes: [{batchId: 'B2', ...ENDPOINT, effort: 'high'}]}); };
        expect((await lane.run()).dispatch?.reason).toBe('WATCH_DISPATCH_ROUTE_CHANGED');
        expect(launches()).toBe(0);
    });

    it('does not spend an operator capsule while dispatch is off, even before the first accept', async () => {
        lane.settings = NO_DISPATCH;
        const ready = {...lane.ready(), classification: 'unique' as const, candidateBatchIds: ['B1']};
        expect((await lane.advance().prepare({polled: true, accepts: [], ready})).mayDispatch).toBeFalse();
    });

    it('waits for a launch that holds the lane lock, and says when it did not end', async () => {
        const lock = acquireEffectLocks(lane.laneDir, ['lane'], nodeEffectFileSystem);
        expect(await withQuietLane(lane.laneDir, () => undefined, 50)).toBeFalse();
        const waiting = withQuietLane(lane.laneDir, () => undefined, 5_000);
        lock.release();
        expect(await waiting).toBeTrue();
        writeAdvancePause(lane.laneDir, 'r', new Date());
        clearAdvancePause(lane.laneDir);
        clearAdvancePause(lane.laneDir);
        expect(readAdvancePause(lane.laneDir)).toBeNull();
    });

    it('reads every pause file it does not fully understand as a pause', () => {
        for (const text of ['', '[]', '{}', '{"paused":0}', '{"paused":true,"paused":false}', '{"paused":false,"until":"later"}',
            '{"paused":false,"reason":{}}', '{"paused":false,"at":"soon"}']) {
            writePause(lane, text);
            expect(readAdvancePause(lane.laneDir)).withContext(text).not.toBeNull();
        }
    });
});

describe('operator file trust', () => {
    let lane: AdvanceLane;
    let path: string;
    beforeEach(() => { lane = new AdvanceLane(); path = join(lane.laneDir, POLICY); });
    afterEach(() => { lane.remove(); });
    const read = () => readOwnedLaneFile(lane.laneDir, POLICY);

    it('refuses a group-writable file or directory unless the lane directory is closed', () => {
        const directory = join(lane.laneDir, 'coordinator');
        for (const [root, parent, file, trusted] of [
            [0o755, 0o755, 0o644, true], [0o755, 0o755, 0o664, false], [0o755, 0o775, 0o644, false], [0o700, 0o775, 0o664, true], [0o710, 0o755, 0o664, false]
        ] as const) {
            chmodSync(lane.laneDir, root);
            chmodSync(directory, parent);
            chmodSync(path, file);
            const attempt = expect(read).withContext([root, parent, file].map((mode) => mode.toString(8)).join());
            if (trusted) attempt.not.toThrow(); else attempt.toThrow();
        }
    });

    it('refuses a file whose second name lies outside the closed lane, and a linked directory', () => {
        chmodSync(lane.laneDir, 0o700);
        chmodSync(path, 0o664);
        const alias = join(lane.accept.lane.root, 'alias.json');
        linkSync(path, alias);
        expect(read).toThrowError(/hard link/);
        rmSync(alias);
        expect(read).not.toThrow();
        const outside = join(lane.accept.lane.root, 'outside');
        renameSync(join(lane.laneDir, 'coordinator'), outside);
        symlinkSync(outside, join(lane.laneDir, 'coordinator'));
        expect(read).toThrow();
    });

    it('checks every directory between the lane and the file', () => {
        chmodSync(lane.laneDir, 0o755);
        lane.write('coordinator/deep/file.json', '{}');
        chmodSync(join(lane.laneDir, 'coordinator/deep'), 0o755);
        chmodSync(join(lane.laneDir, 'coordinator'), 0o775);
        expect(() => readOwnedLaneFile(lane.laneDir, 'coordinator/deep/file.json')).toThrow();
        chmodSync(join(lane.laneDir, 'coordinator'), 0o755);
        expect(readOwnedLaneFile(lane.laneDir, 'coordinator/deep/file.json')).toBe('{}');
    });

    it('refuses a FIFO at once instead of waiting for a writer', () => {
        rmSync(path);
        execFileSync('mkfifo', ['-m', '600', path]);
        expect(read).toThrow();
    });

    it('refuses a route that gives a known endpoint another profile', async () => {
        const route = {batchId: 'B2', endpointId: 'ep-1', osUser: 'worker', cliAdapterId: 'codex-cli', model: 'other', effort: 'medium'};
        lane.write('coordinator/dispatch-routes.json', {schemaVersion: 1, implementers: [route], reviewers: []});
        lane.acceptFirst();
        const refused = (await lane.run()).advance;
        expect([refused?.reason, refused?.codes]).toEqual(['WATCH_DISPATCH_ROUTE_PROFILE_MISMATCH', ['LIFECYCLE_ADVANCE_ROUTE_UNPLANNED']]);
        lane.write('coordinator/dispatch-routes.json', {schemaVersion: 1, implementers: [{...route, model: 'gpt-test'}], reviewers: []});
        expect((await lane.run()).dispatch?.status).toBe('dispatched');
    });

    it('refuses an installed route that contradicts its endpoint, and an endpoint with two profiles', async () => {
        const known = {...ENDPOINT, account: 'impl-a', planModel: 'Codex Luna medium'};
        lane.write('coordinator/watch-auto-review.json', {schemaVersion: 1, enabled: false});
        lane.write(ROUTES, {schemaVersion: 1, routes: [{batchId: 'B2', ...ENDPOINT, model: 'other'}]});
        lane.acceptFirst();
        expect((await lane.run()).advance?.reason).toBe('WATCH_DISPATCH_ROUTE_PROFILE_MISMATCH');
        lane.write(ROUTES, {schemaVersion: 1, routes: [{batchId: 'B2', ...ENDPOINT}]});
        lane.write('coordinator/endpoints.json', {schemaVersion: 1, endpoints: [known, {...known, planModel: 'Codex Luna high', effort: 'high'}]});
        expect((await lane.run()).advance?.reason).toBe('WATCH_DISPATCH_ROUTE_PROFILE_MISMATCH');
        // Two wordings of a plan may name one endpoint, as long as they launch the same thing.
        lane.write('coordinator/endpoints.json', {schemaVersion: 1, endpoints: [known, {...known, planModel: 'Codex Luna high'}]});
        expect((await lane.run()).dispatch?.status).toBe('dispatched');
    });

    it('spends no contradictory route while route planning is off', async () => {
        lane.settings = {...ON, WATCH_LANE_AUTO_ROUTES: 'off'};
        lane.write(ROUTES, {schemaVersion: 1, routes: [{batchId: 'B2', ...ENDPOINT, model: 'other'}]});
        lane.acceptFirst();
        const {advance} = await lane.run();
        expect([advance?.reason, lane.authorizes(), lane.accept.lane.runner.invocations.length]).toEqual(['WATCH_DISPATCH_ROUTE_PROFILE_MISMATCH', null, 0]);
    });

    it('accepts an endpoint that is not listed only while every route document agrees on it', async () => {
        const own = {...ENDPOINT, endpointId: 'ep-own'};
        const routes = (reviewer: object) => lane.write('coordinator/dispatch-routes.json',
            {schemaVersion: 1, implementers: [{batchId: 'B2', ...own}], reviewers: [{batchId: 'B9', ...own, ...reviewer}]});
        lane.write(POLICY, lane.policy({endpoints: [{endpointId: 'ep-own', capacityPoolId: 'pool-1'}]}));
        lane.acceptFirst();
        routes({model: 'other'});
        expect((await lane.run()).advance?.reason).toBe('WATCH_DISPATCH_ROUTE_PROFILE_MISMATCH');
        routes({});
        expect((await lane.run()).dispatch?.status).toBe('dispatched');
    });
});
