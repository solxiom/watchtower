import type {DiscoveredLane} from '../../src/foundation/discovery/index.js';
import {
    WatchAttachment, WatchHeartbeat, WatchMechanicalLoop, WatchPreflight, createWatchMechanicalLoop,
    type WatchHeartbeatTimer, type WatchMechanicalCycle, type WatchSignalSource, type WatchTerminationSignal, type WatchTickReport
} from '../../src/foundation/task/watch/index.js';
import {WatchReadySetProjection} from '../../src/foundation/task/watch/WatchReadySetProjection.js';
import {activateWatchIndex, createWatchLaneFixture} from './support/watchPreflightFixtures.js';

const REPORT: WatchTickReport = {
    at: '2026-08-08T00:00:00.000Z', poll: null, dispatch: null, deferred: [], failures: [],
    ready: {classification: 'none', pending: 0, candidateBatchIds: [], unevaluated: []}
};

class ManualTimer implements WatchHeartbeatTimer {
    beat: () => void = () => undefined;
    intervalMs = 0;
    cancelled = false;
    schedule(intervalMs: number, callback: () => void): () => void {
        this.intervalMs = intervalMs;
        this.beat = callback;
        return () => { this.cancelled = true; };
    }
}

class GatedCycle implements WatchMechanicalCycle {
    readonly signals: AbortSignal[] = [];
    private readonly gates: Array<(report: WatchTickReport) => void> = [];
    run(cancellation: AbortSignal): Promise<WatchTickReport> {
        this.signals.push(cancellation);
        return new Promise((resolve) => { this.gates.push(resolve); });
    }
    async release(): Promise<void> {
        this.gates.shift()?.(REPORT);
        await new Promise((resolve) => setImmediate(resolve));
    }
}

function recordingSink() {
    const lines: string[] = [];
    return {lines, write: (line: string): void => { lines.push(line); }};
}

describe('WatchMechanicalLoop', () => {
    it('runs once at attach, then once per heartbeat interval', async () => {
        const timer = new ManualTimer(), cycle = new GatedCycle(), sink = recordingSink();
        const stop = new WatchMechanicalLoop(cycle, {timer}).start(sink);
        expect(cycle.signals.length).toBe(1);
        expect(timer.intervalMs).toBe(150_000);
        await cycle.release();
        timer.beat();
        await cycle.release();
        expect(sink.lines.map((line) => line.slice(0, 10))).toEqual(['WATCH_TICK', 'WATCH_TICK']);
        expect(sink.lines[1]).toContain('"tick":2');
        await stop();
        expect(timer.cancelled).toBeTrue();
    });

    it('skips a beat that lands on a running pass', async () => {
        const timer = new ManualTimer(), cycle = new GatedCycle();
        const stop = new WatchMechanicalLoop(cycle, {timer}).start(recordingSink());
        timer.beat();
        timer.beat();
        expect(cycle.signals.length).toBe(1);
        await cycle.release();
        await stop();
    });

    it('aborts the in-flight pass on stop, waits for it, and writes nothing afterwards', async () => {
        const timer = new ManualTimer(), cycle = new GatedCycle(), sink = recordingSink();
        const stop = new WatchMechanicalLoop(cycle, {timer}).start(sink);
        let stopped = false;
        const stopping = stop().then(() => { stopped = true; });
        await new Promise((resolve) => setImmediate(resolve));
        expect(cycle.signals[0].aborted).toBeTrue();
        expect(stopped).toBeFalse();
        await cycle.release();
        await stopping;
        timer.beat();
        expect(cycle.signals.length).toBe(1);
        expect(sink.lines).toEqual([]);
    });

    it('records an unexpected cycle rejection and keeps ticking', async () => {
        const timer = new ManualTimer(), sink = recordingSink();
        const stop = new WatchMechanicalLoop({run: async () => { throw new Error('boom'); }}, {timer}).start(sink);
        await new Promise((resolve) => setImmediate(resolve));
        timer.beat();
        await new Promise((resolve) => setImmediate(resolve));
        expect(sink.lines.length).toBe(2);
        expect(sink.lines[1]).toMatch(/^WATCH_TICK_ERROR .*"tick":2.*"message":"boom"/);
        await stop();
    });
});

describe('WatchAttachment with a mechanical loop', () => {
    it('starts mechanics with the heartbeat and settles them before resolving', async () => {
        let fire: (signal: WatchTerminationSignal) => void = () => undefined;
        const signals: WatchSignalSource = {onSignal: (handler) => { fire = handler; }, offSignal: () => undefined};
        const heartbeat = {start: () => () => undefined} as unknown as WatchHeartbeat;
        const order: string[] = [];
        const pending = new WatchAttachment({
            signals, sink: recordingSink(), heartbeat, keepAlive: {hold: () => () => { order.push('released'); }}
        }).attach({slug: 'demo', laneId: 'lane'} as DiscoveredLane, {
            start: () => { order.push('started'); return async () => { order.push('settled'); }; }
        });
        fire('SIGINT');
        expect(await pending).toEqual({outcome: 'interrupted', signal: 'SIGINT'});
        expect(order).toEqual(['started', 'settled', 'released']);
    });
});

describe('ready-set projection over a real activated index', () => {
    it('computes candidates from the preflight-pinned generation and names the gates it did not evaluate', async () => {
        const fixture = createWatchLaneFixture();
        try {
            await activateWatchIndex(fixture.laneDir);
            const preflight = await new WatchPreflight({runtimeCatalog: fixture.runtimeCatalog}).run({cwd: fixture.laneDir});
            const summary = await new WatchReadySetProjection({
                laneId: preflight.lane.laneId, laneDir: fixture.laneDir, indexId: preflight.indexId
            }).project();
            expect(summary.pending).toBeGreaterThan(0);
            expect(summary.candidateBatchIds.length).toBeGreaterThan(0);
            expect(summary.unevaluated).toContain('endpoint-route');
        } finally {
            fixture.remove();
        }
    });

    it('exposes the production composition', () => {
        expect(typeof createWatchMechanicalLoop).toBe('function');
    });
});
