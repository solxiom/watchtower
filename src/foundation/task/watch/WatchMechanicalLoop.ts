/**
 * Schedules the mechanical cycle for one foreground attachment: one pass at
 * attach, then one per heartbeat interval.
 *
 * Passes never overlap. A pass that outlives its interval causes the next beat to
 * be skipped, not queued, because the durable cursor makes a skipped poll free
 * and two concurrent polls would only contend for the lane lock. Stopping aborts
 * the in-flight packaged task and waits for it, so no child outlives the watcher.
 */
import type {WatchSink} from './WatchAttachment.js';
import {nodeWatchHeartbeatTimer} from './WatchHeartbeat.js';
import {WATCH_HEARTBEAT_INTERVAL_SEC, type WatchHeartbeatTimer} from './watchHeartbeatContracts.js';
import {renderWatchTick, renderWatchTickError, watchTickFailure, type WatchMechanicalCycle} from './watchMechanicalContracts.js';

export interface WatchMechanicalLoopOptions {
    readonly timer?: WatchHeartbeatTimer;
    readonly intervalSec?: number;
}

export class WatchMechanicalLoop {
    private readonly timer: WatchHeartbeatTimer;
    private readonly intervalSec: number;

    constructor(private readonly cycle: WatchMechanicalCycle, options: WatchMechanicalLoopOptions = {}) {
        this.timer = options.timer ?? nodeWatchHeartbeatTimer;
        this.intervalSec = options.intervalSec ?? WATCH_HEARTBEAT_INTERVAL_SEC;
    }

    /** Starts the first pass and returns a stop function that resolves once nothing is in flight. */
    start(sink: WatchSink): () => Promise<void> {
        const abort = new AbortController();
        let tick = 0;
        let inFlight: Promise<void> | null = null;
        const beat = (): void => {
            if (abort.signal.aborted || inFlight !== null) return;
            tick += 1;
            inFlight = this.pass(tick, sink, abort.signal).finally(() => { inFlight = null; });
        };
        const cancel = this.timer.schedule(this.intervalSec * 1000, beat);
        beat();
        return async () => {
            cancel();
            abort.abort();
            await inFlight;
        };
    }

    /** Never rejects. A pass interrupted by shutdown reports nothing: its failure is the shutdown. */
    private async pass(tick: number, sink: WatchSink, cancellation: AbortSignal): Promise<void> {
        let lines: readonly string[];
        try {
            lines = renderWatchTick(tick, await this.cycle.run(cancellation));
        } catch (error) {
            lines = [renderWatchTickError(tick, new Date().toISOString(), watchTickFailure('poll', error))];
        }
        if (cancellation.aborted) return;
        for (const line of lines) sink.write(line);
    }
}
