/** From a launch to its outcome: the edge, the alarm, the notice, the retry, and the observer agent. */
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {WATCH_OBSERVER_STATE_PATH} from '../../../src/contracts/watchObserver.js';
import type {WatchLaneObserver} from '../../../src/foundation/task/watch/observe/WatchLaneObserver.js';
import {WATCH_ATTENTION_PATH} from '../../../src/foundation/task/watch/observe/watchAttentionContracts.js';
import type {ObservedPass} from '../../../src/foundation/task/watch/observe/watchObserveContracts.js';
import {removeLaneDir} from '../coordinatorQueue/support/queueFixtures.js';
import {AGENT_SESSION, ObservedLane, REVIEW_SESSION, SESSION, settled} from './support/observedLane.js';

describe('dispatch-edge guardianship', () => {
    let lane: ObservedLane;
    let observer: WatchLaneObserver;
    let stop: () => Promise<void>;
    beforeEach(() => {
        lane = new ObservedLane();
        lane.settings = {WATCH_OBSERVER: 'on', WATCH_OBSERVER_EVERY: '1'};
        lane.route('gpt-5.6-luna');
        observer = lane.observer();
        stop = observer.start({write: (line) => { lane.lines.push(line); }});
    });
    afterEach(async () => { await stop(); removeLaneDir(lane.laneDir); });

    async function pass(overrides: Partial<ObservedPass> = {}): Promise<void> {
        observer.afterPass({at: lane.clock.now().toISOString(), inFlight: ['MSP-01'], launched: null, reviews: [], ...overrides});
        await settled();
    }
    const codes = () => lane.observations().at(-1)?.codes;

    it('guards a launch until its worker hands off, and alarms once about one failure', async () => {
        lane.launched();
        await pass({launched: 'MSP-01'});
        const [edge] = lane.edges();
        expect(edge).toEqual(jasmine.objectContaining({
            kind: 'implementer-dispatch', dispatcherRef: 'watch-mechanical', guardStatus: 'active', causationId: 'effect-2',
            downstream: {role: 'implementer', batchId: 'MSP-01', session: SESSION, osUser: 'worker'}, releasedAt: null
        }));

        lane.sessions = [];
        await pass();
        await pass();
        expect(lane.observations().at(-1)).toEqual(jasmine.objectContaining({
            verdict: 'attention', codes: ['SESSION_ABSENT', 'LIFECYCLE_DISPATCH_ZOMBIE'], dispatchEdgeId: edge.edgeId
        }));
        expect(lane.edges().map(({guardStatus}) => guardStatus)).toEqual(['attention']);
        expect(lane.attention().length).toBe(1);
        expect(lane.attention()[0]).toEqual(jasmine.objectContaining({
            event: 'attention', dispatchEdgeId: edge.edgeId, dispatcherRef: 'watch-mechanical', batchId: 'MSP-01', notifyChannel: null
        }));

        lane.worker('implementer', 'handoff');
        await pass();
        expect(lane.edges()).toEqual([jasmine.objectContaining({edgeId: edge.edgeId, guardStatus: 'released', releaseReason: 'handoff'})]);
        expect(lane.attention().length).toBe(1);
    });

    it('opens one edge per launch, whichever watcher sees it, and supersedes the older one', async () => {
        lane.launched();
        await pass();
        await stop();
        observer = lane.observer();
        stop = observer.start({write: (line) => { lane.lines.push(line); }});
        await pass();
        expect(lane.edges().length).toBe(1);
        lane.advance(1);
        lane.launched('launch-2');
        await pass();
        expect(lane.edges().map(({guardStatus, releaseReason}) => [guardStatus, releaseReason]))
            .toEqual([['released', 'superseded'], ['active', null]]);
    });

    it('keeps guarding a blocked worker and reports it stale on its edge', async () => {
        lane.launched();
        lane.worker('implementer', 'blocked');
        lane.sessions = [];
        lane.settings.WATCH_OBSERVER_REMEDY_SESSION_ALERT = 'off';
        await pass();
        expect(lane.observations().at(-1)?.verdict).toBe('ok');
        lane.advance(30);
        await pass();
        const [edge] = lane.edges();
        expect(lane.observations().at(-1)).toEqual(jasmine.objectContaining({
            verdict: 'attention', codes: ['SESSION_ABSENT', 'LIFECYCLE_BLOCKED_STALE'], dispatchEdgeId: edge.edgeId
        }));
        expect(edge.guardStatus).toBe('attention');
    });

    it('guards the reviewer it launched, allows a retry only by policy, and ends at the verdict', async () => {
        lane.launched();
        const handoff = lane.worker('implementer', 'handoff');
        lane.reviewerLaunched(handoff);
        lane.sessions = [REVIEW_SESSION];
        await pass({reviews: [{batchId: 'MSP-01', status: 'launched', reason: null}]});
        expect(lane.edges().at(-1)).toEqual(jasmine.objectContaining({
            kind: 'reviewer-dispatch', dispatcherRef: 'watch-review-launch', causationId: handoff, guardStatus: 'active'
        }));

        lane.sessions = [];
        await pass();
        expect(codes()).toEqual(['SESSION_ABSENT', 'LIFECYCLE_HANDOFF_NO_REVIEWER']);
        expect([...observer.reviewRetries()]).toEqual([]);
        lane.settings.WATCH_OBSERVER_REMEDY_REVIEW_RETRY = 'on';
        await pass();
        expect([...observer.reviewRetries()]).toEqual(['MSP-01']);

        lane.sessions = [REVIEW_SESSION];
        await pass({reviews: [{batchId: 'MSP-01', status: 'launched', reason: null}]});
        expect([...observer.reviewRetries()]).toEqual([]);
        lane.worker('reviewer', 'accept');
        await pass();
        expect(lane.edges().slice(1).map(({releaseReason}) => releaseReason)).toEqual(['superseded', 'accept']);
    });

    it('reports a refused review launch at once', async () => {
        lane.worker('implementer', 'handoff');
        await pass({reviews: [{batchId: 'MSP-01', status: 'refused', reason: 'WATCH_REVIEW_ROUTE_MISSING'}]});
        expect(codes()).toEqual(['LIFECYCLE_HANDOFF_NO_REVIEWER']);
    });

    it('escalates each problem once per attachment with predictable text, and reports the refusal', async () => {
        lane.settings.WATCH_OBSERVER_NOTIFY = 'both';
        for (const sessions of [[], [SESSION], []]) {
            lane.sessions = sessions;
            await pass();
        }
        expect(lane.escalations).toEqual(['wt watch attention: MSP-01: SESSION_ABSENT']);
        expect(lane.attention().map(({event}) => event)).toEqual(['attention', 'escalation', 'attention']);
        expect(lane.attention()[1]).toEqual(jasmine.objectContaining({outcome: lane.escalation}));
        const report = readFileSync(join(lane.laneDir, WATCH_ATTENTION_PATH), 'utf8').trimEnd().split('\n');
        expect(report.length).toBe(3);
    });

    it('stays silent when notify is off', async () => {
        lane.settings.WATCH_OBSERVER_NOTIFY = 'off';
        lane.sessions = [];
        await pass();
        expect(lane.attention()).toEqual([]);
        expect(existsSync(join(lane.laneDir, WATCH_ATTENTION_PATH))).toBeFalse();
    });

    it('reports a watcher that missed its heartbeats while work was in flight', async () => {
        await pass();
        lane.stale = true;
        await pass();
        expect(lane.attention().map((record) => [record.batchId, record.event])).toEqual([[null, 'attention']]);
        expect(lane.observations().some(({codes: seen}) => seen.includes('LIFECYCLE_WATCHER_STALE'))).toBeTrue();
    });

    describe('with an observer agent', () => {
        beforeEach(() => { lane.settings.WATCH_OBSERVER_MODEL = 'cheap-1'; });

        it('starts one session, wakes it only when the state changed, and never sends pane text', async () => {
            await pass();
            await pass();
            expect(lane.started.length).toBe(1);
            expect(lane.sent).toEqual([]);
            expect(observer.agentSession()).toBe(AGENT_SESSION);
            lane.sessions = [AGENT_SESSION];
            await pass();
            await pass();
            expect(lane.sent.map((line) => JSON.parse(line) as object)).toEqual([jasmine.objectContaining({
                card: 'attention', lane: 'demo', queueDepth: 0, batches: [jasmine.objectContaining({batchId: 'MSP-01', codes: ['SESSION_ABSENT']})]
            })]);
            expect([...lane.started, ...lane.sent].join()).not.toContain('interrupt');
            expect(JSON.parse(readFileSync(join(lane.laneDir, WATCH_OBSERVER_STATE_PATH), 'utf8'))).toEqual(jasmine.objectContaining({phase: 'attention'}));
        });

        it('types nothing into a dialog and delivers the card afterwards', async () => {
            await pass();
            lane.worker('implementer', 'handoff');
            lane.panes = ['Do you trust the files in this folder?'];
            lane.settings.WATCH_OBSERVER_BLOCKED_GRACE_MIN = '0';
            await pass();
            expect(lane.sent).toEqual([]);
            lane.panes = ['> '];
            await pass();
            expect(lane.sent.length).toBe(1);
        });

        it('waits longer after each failed start and says so', async () => {
            lane.startWorks = false;
            for (const minutes of [0, 1, 2, 3, 2]) { lane.advance(minutes); await pass(); }
            expect(lane.started.length).toBe(3);
            expect(lane.observations().filter(({codes: seen}) => seen.includes('OBSERVE_AGENT_UNAVAILABLE')).length).toBe(3);
        });
    });
});
