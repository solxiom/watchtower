/** A reviewer session that outlived its verdict must not hide a handoff nobody reviews (MSP-02, 2026-12-29). */
import {reviewSessionName} from '../../../src/foundation/status/statusBatchEvidence.js';
import type {WatchLaneObserver} from '../../../src/foundation/task/watch/observe/WatchLaneObserver.js';
import type {ObservedPass} from '../../../src/foundation/task/watch/observe/watchObserveContracts.js';
import {removeLaneDir} from '../coordinatorQueue/support/queueFixtures.js';
import {ObservedLane, SESSION, settled} from './support/observedLane.js';

const UNBOUND = 'msp-review-MSP-01-reviewer';

describe('observer with a reviewer session from an earlier handoff', () => {
    let lane: ObservedLane;
    let observer: WatchLaneObserver;
    let stop: () => Promise<void>;
    beforeEach(() => {
        lane = new ObservedLane();
        lane.settings = {WATCH_OBSERVER: 'on', WATCH_OBSERVER_EVERY: '1'};
        lane.route('gpt-5.6-luna');
        lane.launched();
        observer = lane.observer();
        stop = observer.start({write: (line) => { lane.lines.push(line); }});
    });
    afterEach(async () => { await stop(); removeLaneDir(lane.laneDir); });

    const steps = (): readonly string[] => {
        const [first] = lane.attention();
        return first.event === 'attention' ? first.recommendedOperatorSteps : [];
    };

    async function pass(overrides: Partial<ObservedPass> = {}): Promise<void> {
        observer.afterPass({at: lane.clock.now().toISOString(), inFlight: ['MSP-01'], launched: null, reviews: [], ...overrides});
        await settled();
    }

    /** First handoff, its launched reviewer, the rejection, and a second handoff while that session stays open. */
    function rejectedThenHandedOff(session: string, first = lane.worker('implementer', 'handoff')): string {
        lane.reviewerLaunched(first, session);
        lane.advance(27);
        lane.worker('reviewer', 'reject', session);
        lane.advance(7);
        const second = lane.worker('implementer', 'handoff');
        lane.sessions = [SESSION, session];
        lane.panes = ['Review finished. One reject recorded.', '› '];
        return second;
    }

    it('alarms on the first look and names the session to close', async () => {
        rejectedThenHandedOff(UNBOUND);
        lane.advance(1);
        await pass({reviews: [{batchId: 'MSP-01', status: 'skipped', reason: 'WATCH_REVIEW_SESSION_LIVE'}]});
        const [seen] = lane.observations();
        expect(seen).toEqual(jasmine.objectContaining({trigger: 'attach', verdict: 'attention', codes: ['LIFECYCLE_HANDOFF_NO_REVIEWER']}));
        expect(seen.summary).toContain(`${UNBOUND} already answered an earlier handoff`);
        expect(steps()).toContain(`Close the finished reviewer session: tmux kill-session -t =${UNBOUND}`);
    });

    it('recognizes a leftover session by the handoff in its name', async () => {
        const first = lane.worker('implementer', 'handoff');
        const session = reviewSessionName('msp', 'MSP-01', 'reviewer', first);
        rejectedThenHandedOff(session, first);
        await pass();
        expect(lane.observations()[0].summary).toContain(`${session} already answered`);
    });

    it('watches the new reviewer, not the leftover one, once it was launched', async () => {
        const second = rejectedThenHandedOff(UNBOUND);
        const current = reviewSessionName('msp', 'MSP-01', 'reviewer', second);
        lane.reviewerLaunched(second, current);
        lane.sessions = [SESSION, UNBOUND, current];
        lane.panes = ['• Working (3s • esc to interrupt)'];
        await pass({reviews: [{batchId: 'MSP-01', status: 'launched', reason: 'WATCH_REVIEW_SESSION_STALE'}]});
        expect(lane.observations().at(-1)).toEqual(jasmine.objectContaining({verdict: 'ok', session: current}));
        expect(lane.edges().at(-1)).toEqual(jasmine.objectContaining({guardStatus: 'active', causationId: second}));
        expect(lane.edges().at(-1)?.downstream.session).toBe(current);

        lane.sessions = [SESSION, UNBOUND];
        await pass();
        expect(lane.observations().at(-1)?.codes).toEqual(['SESSION_ABSENT', 'LIFECYCLE_HANDOFF_NO_REVIEWER']);
    });

    it('leaves a handoff newer than the pass to the next review-launch stage', async () => {
        const at = lane.clock.now().toISOString();
        rejectedThenHandedOff(UNBOUND);
        await pass({at});
        expect(lane.observations()[0].verdict).toBe('ok');
        await pass();
        expect(lane.observations().at(-1)?.verdict).toBe('attention');
    });

    it('keeps following a review that an older release launched without a handoff in its name', async () => {
        const handoff = lane.worker('implementer', 'handoff');
        lane.write('state/review-auto-launch.json', JSON.stringify({schemaVersion: 1, byBatch: {'MSP-01': handoff}}));
        lane.sessions = [SESSION, UNBOUND];
        await pass();
        expect(lane.observations()[0]).toEqual(jasmine.objectContaining({verdict: 'ok', session: UNBOUND}));
        expect(lane.edges().at(-1)?.downstream.session).toBe(UNBOUND);
    });

    it('asks a person about a live reviewer that cannot be tied to the handoff', async () => {
        lane.worker('implementer', 'handoff');
        lane.sessions = [SESSION, 'msp-review-MSP-01-somebody'];
        await pass();
        expect(lane.observations()[0].codes).toEqual(['LIFECYCLE_HANDOFF_NO_REVIEWER']);
        expect(steps().join()).toContain('attach -t =msp-review-MSP-01-somebody');
    });
});
