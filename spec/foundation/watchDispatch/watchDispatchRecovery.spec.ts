/**
 * Recovery of a launch whose outcome is in doubt: what each tmux answer proves,
 * what is journaled for it, and that at most one retry follows. The journal, the
 * lane lock, and the envelopes are real; tmux and the runtime process are doubles.
 */
import {existsSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {
    acquireEffectLocks, appendEffectPhase, effectJournalPath, nodeEffectFileSystem, readEffectJournal
} from '../../../src/foundation/effect/index.js';
import {leavesBatchWaiting, type WatchDispatchReport} from '../../../src/foundation/task/watch/dispatch/watchDispatchContracts.js';
import {readReviewAttempts} from '../../../src/foundation/task/watch/review/reviewAttempts.js';
import {WatchReviewAutoLauncher} from '../../../src/foundation/task/watch/review/WatchReviewAutoLauncher.js';
import {RUNTIME_TARGET, bindingFor, countingIds, fixedClock, resolverFor} from '../effect/support/effectFixtures.js';
import {AuthorizeLane} from './support/dispatchAuthorizeFixture.js';
import {DispatchLane, LANE, ROUTE} from './support/watchDispatchFixture.js';

const SESSION = 'msp-batch-B1';
const UNPROVEN = ['prepared', 'attempted', 'uncertain'];

let lane: DispatchLane;
beforeEach(() => { lane = new DispatchLane(); });
afterEach(() => { lane.remove(); });

async function interruptLaunch(): Promise<void> {
    lane.runner.outcome = 'throws';
    expect((await lane.dispatch()).status).toBe('uncertain');
    lane.runner.outcome = 'applied';
}

/** Rewrites the journal to end after `count` records, as a killed watcher leaves it. */
function truncateJournal(count: number): void {
    const {records} = readEffectJournal(lane.laneDir, nodeEffectFileSystem);
    writeFileSync(effectJournalPath(lane.laneDir), records.slice(0, count).map((record) => `${JSON.stringify(record)}\n`).join(''));
}

function expectBlocked(report: WatchDispatchReport, status: string, reason: string, guidance: string): void {
    expect([report.status, report.reason]).withContext(String(report.detail)).toEqual([status, reason]);
    expect(report.detail).toContain(guidance);
    expect(leavesBatchWaiting(report)).toBeTrue();
    expect(lane.runner.invocations.length).toBe(1);
}

describe('watch dispatch recovery: a launch that stays blocked', () => {
    beforeEach(interruptLaunch);

    it('names the live session to attach to, and never repeats or adopts its launch', async () => {
        lane.tmux = ['other', SESSION];
        lane.writeCapsule({}, {proposalId: 'prop-second'});
        for (let pass = 0; pass < 2; pass += 1) {
            expectBlocked(await lane.dispatch(), 'uncertain', 'WATCH_DISPATCH_SESSION_PRESENT', `tmux attach -t =${SESSION}`);
        }
        expect(lane.phases()).toEqual(UNPROVEN);
    });

    it('takes a tmux that does not answer as no evidence', async () => {
        lane.tmux = null;
        expectBlocked(await lane.dispatch(), 'uncertain', 'WATCH_DISPATCH_SESSION_UNKNOWN', 'tmux new-session -d');
        expect(lane.phases()).toEqual(UNPROVEN);
    });

    it('writes nothing while another effect holds the lane lock', async () => {
        lane.tmux = [];
        const held = acquireEffectLocks(lane.laneDir, ['lane'], nodeEffectFileSystem);
        const report = await lane.dispatch();
        held.release();
        expectBlocked(report, 'uncertain', 'WATCH_DISPATCH_UNRESOLVED', 'lane lock');
        expect(lane.phases()).toEqual(UNPROVEN);
    });

    it('discards its observation when the journal moved while tmux was asked', async () => {
        const report = await lane.dispatch({sessions: async () => {
            const {records, nextSequence} = readEffectJournal(lane.laneDir, nodeEffectFileSystem);
            const {laneId, correlationId, causationId, policyVersion, payload} = records[0];
            appendEffectPhase(lane.laneDir, {
                ...payload, schemaVersion: 1, laneId, cycleId: correlationId, proposalId: String(causationId), policyVersion,
                taskId: '', scope: 'external', parameters: {}, snapshotDigest: '', preconditionDigest: 'sha256:0'
            }, 'verified', 'settled by another watcher', nextSequence, {files: nodeEffectFileSystem, clock: fixedClock(), ids: countingIds('other')});
            return [];
        }});
        expectBlocked(report, 'uncertain', 'WATCH_DISPATCH_UNRESOLVED', 'journal changed');
        expect(lane.phases()).toEqual([...UNPROVEN, 'verified']);
    });
});

describe('watch dispatch recovery: an absent session', () => {
    it('journals the launch failed, says how to retry, and launches nothing in that pass', async () => {
        await interruptLaunch();
        lane.tmux = [`${SESSION}0`, 'other'];
        lane.writeCapsule({}, {proposalId: 'prop-second'});

        expectBlocked(await lane.dispatch(), 'refused', 'WATCH_DISPATCH_RECOVERED', 'wt coordinator dispatch authorize');
        expect(lane.phases()).toEqual([...UNPROVEN, 'failed']);
        const {records} = readEffectJournal(lane.laneDir, nodeEffectFileSystem);
        const [first, last] = [records[0], records[3]];
        expect<unknown>(last.payload).toEqual({...first.payload, phase: 'failed', outcome: jasmine.stringContaining(SESSION)});
        expect([last.laneId, last.correlationId, last.causationId, last.policyVersion])
            .toEqual([first.laneId, first.correlationId, first.causationId, first.policyVersion]);
    });

    it('allows exactly one verified retry, and only under a new proposal', async () => {
        await interruptLaunch();
        lane.tmux = [];
        await lane.dispatch();
        for (let pass = 0; pass < 2; pass += 1) {
            expectBlocked(await lane.dispatch(), 'refused', 'WATCH_DISPATCH_PREVIOUS_ATTEMPT_FAILED', 'wt coordinator dispatch authorize');
        }

        lane.writeCapsule({}, {proposalId: 'prop-second'});
        expect((await lane.dispatch()).status).toBe('dispatched');
        expect((await lane.dispatch()).status).toBe('already-dispatched');
        expect(lane.runner.invocations.length).toBe(2);
        expect(lane.phases()).toEqual([...UNPROVEN, 'failed', 'prepared', 'attempted', 'verified']);
    });

    for (const [phase, count] of [['prepared', 1], ['attempted', 2]] as const) {
        it(`recovers a watcher killed after it journaled ${phase}, and spends the envelope it left`, async () => {
            await interruptLaunch();
            truncateJournal(count);
            const directory = join(lane.laneDir, 'coordinator', 'effects');
            const [receipt] = readdirSync(directory).filter((name) => name.endsWith('.consumed'));
            const envelope = join(directory, receipt.replace(/\.consumed$/u, ''));
            writeFileSync(envelope, '{}');
            lane.tmux = [];

            expect((await lane.dispatch()).reason).toBe('WATCH_DISPATCH_RECOVERED');
            expect(existsSync(envelope)).toBeFalse();
            expect(lane.phases()).toEqual([...UNPROVEN.slice(0, count), 'failed']);
        });
    }

    it('lets the operator command authorize the retry that was refused before', async () => {
        const operator = new AuthorizeLane();
        lane.remove();
        lane = operator;
        const first = await operator.authorize();
        await interruptLaunch();
        await expectAsync(operator.authorize()).toBeRejected();

        operator.tmux = [];
        await operator.dispatch();
        expect((await operator.authorize()).proposalId).not.toBe(first.proposalId);
        expect((await operator.dispatch()).status).toBe('dispatched');
    });
});

describe('watch dispatch recovery: a reviewer launch in doubt', () => {
    it('is left to the review, which never repeats it', async () => {
        expect((await lane.dispatch()).status).toBe('dispatched');
        const handoff = {
            schemaVersion: 1, eventId: 'handoff-1', type: 'handoff', sequence: 0, at: '2026-08-08T00:00:00.000Z', laneId: LANE,
            producer: 'coordinator-worker-event', correlationId: 'B1', causationId: null, policyVersion: 'shipping-v1',
            payload: {role: 'implementer', batch: 'B1', session: SESSION}
        };
        lane.write(join(lane.laneDir, 'state', 'worker-events.jsonl'), `${JSON.stringify(handoff)}\n`);
        lane.write(join(lane.laneDir, 'coordinator', 'reviewer-routes.json'), JSON.stringify({schemaVersion: 1, routes: [{...ROUTE, endpointId: 'ep-2', osUser: 'reviewer'}]}));
        const review = new WatchReviewAutoLauncher({
            pack: async () => lane.pack, bindings: () => lane.bindings(), runner: lane.runner, clock: fixedClock(), ids: countingIds('review'),
            runtime: {target: () => RUNTIME_TARGET, actions: () => resolverFor(bindingFor('dispatch-batch')), accepts: () => true},
            sessions: async () => [], accepts: () => true
        });
        const launch = async () => (await review.run(lane.context, true, () => new Set(['B1']))).map(({reason}) => reason);
        lane.runner.outcome = 'throws';
        expect(await launch()).toEqual(['WATCH_REVIEW_LAUNCH_UNCERTAIN']);
        lane.runner.outcome = 'applied';
        const before = lane.phases();

        lane.tmux = [];
        lane.writeCapsule({}, {proposalId: 'prop-second'});
        await lane.dispatch();
        expect(lane.phases()).toEqual(before);
        expect(readReviewAttempts(lane.laneDir, 'handoff-1')[1]).toBe('in-doubt');
        expect(await launch()).toEqual(['WATCH_REVIEW_LAUNCH_UNCERTAIN']);
        expect(lane.runner.invocations.length).toBe(2);
    });
});
