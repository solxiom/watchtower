/** An operator's acknowledgement releases exactly one edge and is final. */
import {DISPATCH_EDGES_PATH, foldDispatchEdges, type DispatchEdge} from '../../src/contracts/watchDispatchEdges.js';
import {WatchGuardService} from '../../src/foundation/task/index.js';
import {appendDispatchEdge, readDispatchEdges} from '../../src/foundation/task/watch/guard/dispatchEdgeFile.js';
import {createWatchLaneFixture, type WatchLaneFixture} from './support/watchPreflightFixtures.js';

const EDGE: DispatchEdge = {
    schemaVersion: 1, edgeId: 'edge-0123456789abcdef', laneId: 'l', kind: 'implementer-dispatch', dispatcherRef: 'watch-mechanical',
    downstream: {role: 'implementer', batchId: 'B1', session: 'wt-batch-B1', osUser: null}, dispatchedAt: '2026-08-01T00:00:00.000Z',
    guardSince: '2026-08-01T00:00:00.000Z', causationId: 'e', guardStatus: 'attention', releasedAt: null, releaseReason: null
};

describe('watch guard acknowledgement', () => {
    let fixture: WatchLaneFixture;
    beforeEach(() => { fixture = createWatchLaneFixture(); appendDispatchEdge(fixture.laneDir, EDGE); });
    afterEach(() => { fixture.remove(); });

    it('releases the named edge once, against a watcher that writes later', () => {
        const query = {cwd: fixture.laneDir};
        expect(new WatchGuardService().acknowledge(query, EDGE.edgeId)).toEqual(jasmine.objectContaining({changed: true}));
        appendDispatchEdge(fixture.laneDir, EDGE);
        const [edge] = readDispatchEdges(fixture.laneDir);
        expect([edge.guardStatus, edge.releaseReason]).toEqual(['released', 'operator-ack']);
        expect(new WatchGuardService().acknowledge(query, EDGE.edgeId).changed).toBeFalse();
        expect(() => new WatchGuardService().acknowledge(query, 'edge-ffffffffffffffff')).toThrowMatching((error: {code?: string}) => error.code === 'ERR_INVALID_ARGUMENT');
    });

    it('skips torn and foreign lines', () => {
        expect(DISPATCH_EDGES_PATH).toBe('state/watch-dispatch-edges.jsonl');
        expect(foldDispatchEdges(`{"schemaVersion":1\n[]\n${JSON.stringify({...EDGE, guardStatus: 'odd'})}\n${JSON.stringify(EDGE)}\n`)).toEqual([EDGE]);
    });
});
