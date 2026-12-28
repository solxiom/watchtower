/**
 * The operator's half of a preauthorized dispatch, over real lane and Git bytes.
 * The watcher that spends the result is the production `WatchDispatcher`.
 */
import Ajv2020 from 'ajv/dist/2020.js';
import {chmodSync, existsSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {acquireEffectLocks, nodeEffectFileSystem} from '../../../src/foundation/effect/index.js';
import {ProposalValidator} from '../../../src/foundation/proposal/index.js';
import {parseAuthorizationCapsule} from '../../../src/foundation/index/assembly/IndexBuildAuthorizationSource.js';
import {readWorkerRoute} from '../../../src/foundation/task/watch/dispatch/watchDispatchAuthority.js';
import {WatchDispatchRefusal} from '../../../src/foundation/task/watch/dispatch/watchDispatchContracts.js';
import {laneDigest} from '../coordinatorMutation/support/mutationFixtures.js';
import {FUTURE, PAST} from '../proposal/support/proposalFixtures.js';
import {AuthorizeLane, JOURNAL} from './support/dispatchAuthorizeFixture.js';
import {CAPSULE, LANE, ROUTE, ROUTES} from './support/watchDispatchFixture.js';

let lane: AuthorizeLane;
beforeEach(() => { lane = new AuthorizeLane(); });
afterEach(() => { lane.remove(); });

/** Every refusal must leave the lane byte-identical. */
async function expectRefusal(reason: string, attempt: () => unknown = () => lane.authorize()): Promise<void> {
    const before = laneDigest(lane.laneDir);
    let caught: unknown = null;
    try { await attempt(); } catch (error) { caught = error; }
    expect(caught instanceof WatchDispatchRefusal ? caught.reason : String(caught)).toBe(reason);
    expect(laneDigest(lane.laneDir)).toEqual(before);
}

const mode = (path: string): number => statSync(join(lane.laneDir, path)).mode & 0o777;
const coordinatorEvent = (sequence: number, laneId = LANE): string => `${JSON.stringify({
    schemaVersion: 1, eventId: `e${sequence}`, type: 'coordinator-triggered', sequence, at: PAST, laneId, producer: 'wt',
    correlationId: 'k', causationId: null, policyVersion: 'shipping-v1', payload: {}
})}\n`;

describe('dispatch authorize: capsule', () => {
    it('previews a capsule the validator accepts and writes nothing', async () => {
        const before = laneDigest(lane.laneDir);
        const result = await lane.authorize({apply: false});
        const {proposal, state} = parseAuthorizationCapsule(result.capsule, 'preview');

        expect(new ProposalValidator().validateProposal(proposal, state).valid).toBeTrue();
        expect([state.origin, state.decisionClass, proposal.type]).toEqual(['M0-system', 'M0', 'select-ready-batch']);
        expect(proposal.requestedEffects).toEqual([{effect: 'dispatch-batch'}]);
        expect(result.files.map(({status}) => status)).toEqual(['would-write', 'would-write']);
        expect(laneDigest(lane.laneDir)).toEqual(before);
    });

    it('applies exactly the previewed bytes, which the watcher then spends', async () => {
        expect((await lane.dispatch()).reason).toBe('WATCH_DISPATCH_AUTHORIZATION_MISSING');
        const preview = await lane.authorize({apply: false});
        const applied = await lane.authorize();

        expect(readFileSync(join(lane.laneDir, CAPSULE), 'utf8')).toBe(preview.capsule);
        expect(readFileSync(join(lane.laneDir, ROUTES), 'utf8')).toBe(String(preview.routes));
        expect(applied.files).toEqual([{path: ROUTES, status: 'written'}, {path: CAPSULE, status: 'written'}]);
        expect([mode(CAPSULE), mode(ROUTES), mode('coordinator/authorizations')]).toEqual([0o644, 0o644, 0o755]);
        expect(readdirSync(join(lane.laneDir, 'coordinator', 'authorizations'))).toEqual(['watch-dispatch.json']);
        expect((await lane.dispatch()).status).toBe('dispatched');
        expect(lane.phases()).toEqual(['prepared', 'attempted', 'verified']);
    });

    it('keeps the exact modes under a restrictive umask', async () => {
        const previous = process.umask(0o077);
        try { await lane.authorize(); } finally { process.umask(previous); }
        expect([mode(CAPSULE), mode(ROUTES), mode('coordinator/authorizations')]).toEqual([0o644, 0o644, 0o755]);
    });

    it('is a no-op when repeated, and renews an expired capsule under the same proposal', async () => {
        const first = await lane.authorize();
        lane.now = '2026-08-06T12:30:00Z';
        const again = await lane.authorize();
        expect(again.files.map(({status}) => status)).toEqual(['unchanged', 'unchanged']);
        expect(again.expiresAt).toBe(first.expiresAt);

        lane.now = '2026-08-09T12:00:00Z';
        const renewed = await lane.authorize();
        expect(renewed.proposalId).toBe(first.proposalId);
        expect(renewed.files.map(({status}) => status)).toEqual(['unchanged', 'written']);
        expect(Date.parse(renewed.expiresAt)).toBeGreaterThan(Date.parse(lane.now));
    });

    it('names the unspent proposal it replaces', async () => {
        const first = await lane.authorize({endpoints: [{endpointId: 'ep-1', capacityPoolId: 'pool-1'}, {endpointId: 'ep-2', capacityPoolId: 'pool-2'}]});
        const second = await lane.authorize();
        expect(second.proposalId).not.toBe(first.proposalId);
        expect(second.replacedProposalId).toBe(first.proposalId);
    });

    it('refuses a batch outside the pack', () => expectRefusal('DISPATCH_AUTHORIZE_BATCH_UNKNOWN', () => lane.authorize({batchId: 'B9'})));

    it('reports gates it does not decide without refusing', async () => {
        lane.gates = [{reason: 'WATCH_DISPATCH_NOT_READY', detail: 'later'}];
        const result = await lane.authorize();
        expect(result.remainingGates).toEqual(lane.gates);
        expect(existsSync(join(lane.laneDir, CAPSULE))).toBeTrue();
    });
});

describe('dispatch authorize: reviewer acceptance', () => {
    it('takes documents that match the published schema', () => {
        const schema = JSON.parse(readFileSync(join(process.cwd(), 'docs/spec/schemas/predecessor-acceptance-document.schema.json'), 'utf8')) as object;
        const validate = new Ajv2020({strict: false}).compile(schema);
        for (const path of [lane.indexRecord, lane.projectionRecord]) {
            const document = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
            expect(validate(document)).withContext(JSON.stringify(validate.errors)).toBeTrue();
            expect(validate({...document, digest: 'x'})).toBeFalse();
        }
    });

    it('refuses a missing record', async () => {
        rmSync(lane.projectionRecord);
        await expectRefusal('DISPATCH_AUTHORIZE_ACCEPTANCE_MISSING');
        await expectRefusal('DISPATCH_AUTHORIZE_ACCEPTANCE_MISSING',
            () => lane.authorize({acceptance: {index: join(lane.repo, 'absent', 'index.json'), projection: lane.projectionRecord}}));
    });

    it('refuses one record offered twice', () => expectRefusal('DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID',
        () => lane.authorize({acceptance: {index: lane.indexRecord, projection: lane.indexRecord}})));

    it('refuses corrupt, repeated-member, or extended records', async () => {
        const valid = readFileSync(lane.indexRecord, 'utf8');
        for (const text of ['{', '[]', valid.replace('{', '{"verdict":"accept",'), valid.replace('{', '{"committed":true,')]) {
            lane.write(lane.indexRecord, text);
            lane.commit('corrupt');
            await expectRefusal('DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID');
        }
    });

    it('refuses anything but an independent reviewer acceptance of the current subject', async () => {
        const invalid = [
            {verdict: 'reject'}, {independent: false}, {reviewerRole: 'author'}, {reviewerSessionId: 'someone-else'}, {subjectId: 'index-0'},
            {subjectRevision: 2}, {subjectDigest: `sha256:${'0'.repeat(64)}`}, {packSealId: 'seal-0'}, {journalIdentity: 'x'}
        ];
        for (const override of invalid) {
            lane.writeRecords(override);
            await expectRefusal('DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID');
        }
    });

    it('refuses a record that is untracked or edited after its commit', async () => {
        lane.write(lane.indexRecord, `${readFileSync(lane.indexRecord, 'utf8')}\n`);
        await expectRefusal('DISPATCH_AUTHORIZE_ACCEPTANCE_UNCOMMITTED');
        const untracked = join(lane.repo, 'acceptance', 'new.json');
        lane.commit('edited');
        lane.write(untracked, readFileSync(lane.indexRecord, 'utf8'));
        await expectRefusal('DISPATCH_AUTHORIZE_ACCEPTANCE_UNCOMMITTED',
            () => lane.authorize({acceptance: {index: untracked, projection: lane.projectionRecord}}));
    });

    it('refuses a record outside the bound repositories or behind a link', async () => {
        await expectRefusal('DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID',
            () => lane.authorize({acceptance: {index: lane.operatorRoutes, projection: lane.projectionRecord}}));
        const link = join(lane.repo, 'acceptance', 'link.json');
        symlinkSync(lane.indexRecord, link);
        await expectRefusal('DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID',
            () => lane.authorize({acceptance: {index: link, projection: lane.projectionRecord}}));
    });

    it('goes stale when the journal it accepted grows, and accepts a new review', async () => {
        lane.write(join(lane.laneDir, JOURNAL), coordinatorEvent(0));
        await expectRefusal('DISPATCH_AUTHORIZE_ACCEPTANCE_INVALID');
        lane.writeRecords();
        expect((await lane.authorize()).files.length).toBe(2);
    });

    it('refuses a journal it cannot trust', async () => {
        for (const text of ['{}\n', coordinatorEvent(0).trimEnd(), coordinatorEvent(1), coordinatorEvent(0, 'lane-2')]) {
            lane.write(join(lane.laneDir, JOURNAL), text);
            await expectRefusal('DISPATCH_AUTHORIZE_LANE_STATE_INVALID');
        }
    });
});

describe('dispatch authorize: live lane state', () => {
    it('refuses with the validator\'s code while a hold covers the batch, and does not record the hold', async () => {
        const holds = (expiresAt: string) => lane.write(join(lane.laneDir, 'coordinator', 'holds', 'holds.json'), JSON.stringify({
            schemaVersion: 1, laneId: LANE, projectionRevision: 1,
            holds: [{holdId: 'h1', scope: ['B1'], reason: 'safety', origin: 'operator', createdAt: PAST, expiresAt}]
        }));
        holds(FUTURE);
        await expectRefusal('PROPOSAL_CLAIM_CONFLICT', () => lane.authorize({apply: false}));
        await expectRefusal('PROPOSAL_CLAIM_CONFLICT');
        holds(PAST);
        const {state} = parseAuthorizationCapsule((await lane.authorize()).capsule, 'applied');
        expect(state.activeHolds).toEqual([]);
    });

    it('never replaces the authorization of a dispatched batch', async () => {
        await lane.authorize();
        await lane.dispatch();
        await expectRefusal('DISPATCH_AUTHORIZE_ALREADY_DISPATCHED');
        await expectRefusal('DISPATCH_AUTHORIZE_ALREADY_DISPATCHED',
            () => lane.authorize({endpoints: [{endpointId: 'ep-1', capacityPoolId: 'other'}]}));
    });

    it('refuses while an earlier launch is in doubt', async () => {
        await lane.authorize();
        lane.runner.outcome = 'throws';
        await lane.dispatch();
        await expectRefusal('WATCH_DISPATCH_UNRESOLVED');
    });

    it('gives a provably failed launch a new proposal, so it can be retried', async () => {
        const first = await lane.authorize();
        lane.runner.outcome = 'not-applied';
        await lane.dispatch();
        lane.runner.outcome = 'applied';
        expect((await lane.dispatch()).reason).toBe('WATCH_DISPATCH_PREVIOUS_ATTEMPT_FAILED');
        expect((await lane.authorize()).proposalId).not.toBe(first.proposalId);
        expect((await lane.dispatch()).status).toBe('dispatched');
    });
});

describe('dispatch authorize: worker routes', () => {
    const install = (apply = true) => lane.authorizer().installRoutes({routesPath: lane.operatorRoutes, apply});

    it('round-trips a route through the watcher\'s reader', () => {
        expect(install(false).files).toEqual([{path: ROUTES, status: 'would-write'}]);
        expect(existsSync(join(lane.laneDir, ROUTES))).toBeFalse();
        expect(install().files).toEqual([{path: ROUTES, status: 'written'}]);
        expect(readWorkerRoute(lane.laneDir, 'B1')).toEqual(ROUTE);
        expect(install().files).toEqual([{path: ROUTES, status: 'unchanged'}]);
    });

    it('refuses routes outside the closed contract or repeated for one batch', async () => {
        const invalid = [[ROUTE, ROUTE], [{...ROUTE, osUser: 'root'}], [{...ROUTE, command: 'sh'}], [{...ROUTE, model: '--flag'}], [{...ROUTE, endpointId: ''}]];
        for (const routes of invalid) {
            lane.writeOperatorRoutes(routes);
            await expectRefusal('WATCH_DISPATCH_ROUTE_INVALID', install);
            await expectRefusal('WATCH_DISPATCH_ROUTE_INVALID');
        }
        rmSync(lane.operatorRoutes);
        await expectRefusal('WATCH_DISPATCH_ROUTE_INVALID', install);
    });

    it('refuses endpoints the new or the installed capsule does not admit', async () => {
        lane.writeOperatorRoutes([ROUTE, {...ROUTE, batchId: 'B2', endpointId: 'ep-9'}]);
        await expectRefusal('WATCH_DISPATCH_ENDPOINT_NOT_ADMITTED');
        lane.writeOperatorRoutes([ROUTE]);
        await lane.authorize();
        lane.writeOperatorRoutes([{...ROUTE, endpointId: 'ep-9'}]);
        await expectRefusal('WATCH_DISPATCH_ENDPOINT_NOT_ADMITTED', install);
    });

    it('uses the installed route when none is given, and requires one for the batch when given', async () => {
        install();
        expect((await lane.authorize({routesPath: undefined})).files).toEqual([{path: CAPSULE, status: 'written'}]);
        lane.writeOperatorRoutes([{...ROUTE, batchId: 'B2'}]);
        await expectRefusal('WATCH_DISPATCH_ROUTE_MISSING');
    });
});

describe('dispatch authorize: lane files', () => {
    it('refuses a location other users can write', async () => {
        lane.write(join(lane.laneDir, 'coordinator', 'authorizations', 'cycle.json'), '{}');
        for (const directory of [lane.laneDir, join(lane.laneDir, 'coordinator'), join(lane.laneDir, 'coordinator', 'authorizations')]) {
            chmodSync(directory, 0o777);
            await expectRefusal('DISPATCH_AUTHORIZE_PATH_UNSAFE', () => lane.authorize({apply: false}));
            await expectRefusal('DISPATCH_AUTHORIZE_PATH_UNSAFE');
            chmodSync(directory, 0o755);
        }
    });

    it('refuses a linked directory, a linked file, and a world-writable file', async () => {
        const directory = join(lane.laneDir, 'coordinator', 'authorizations');
        rmSync(directory, {recursive: true, force: true});
        symlinkSync(lane.repo, directory);
        await expectRefusal('DISPATCH_AUTHORIZE_PATH_UNSAFE');
        rmSync(directory);
        await lane.authorize();
        chmodSync(join(lane.laneDir, CAPSULE), 0o666);
        await expectRefusal('DISPATCH_AUTHORIZE_PATH_UNSAFE');
        rmSync(join(lane.laneDir, CAPSULE));
        symlinkSync(lane.operatorRoutes, join(lane.laneDir, CAPSULE));
        await expectRefusal('DISPATCH_AUTHORIZE_PATH_UNSAFE');
    });

    it('refuses while a dispatch holds the lane lock', async () => {
        const held = acquireEffectLocks(lane.laneDir, ['lane'], nodeEffectFileSystem);
        await expectRefusal('DISPATCH_AUTHORIZE_LANE_LOCKED');
        held.release();
        expect((await lane.authorize()).files.length).toBe(2);
    });

    it('replaces a capsule that no longer parses', async () => {
        lane.write(join(lane.laneDir, CAPSULE), '{');
        expect((await lane.authorize()).replacedProposalId).toBeNull();
        expect((await lane.dispatch()).status).toBe('dispatched');
    });
});
