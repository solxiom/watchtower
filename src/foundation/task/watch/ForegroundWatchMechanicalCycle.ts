/**
 * One bounded, model-free pass of the foreground watcher
 * (`docs/spec/coordinator-automation.md` §14 steps 1–5 and 10).
 *
 * It sequences accepted owners and holds no algorithm of its own: the packaged
 * `coordinator.poll-triggers` task scans, `WatcherPoller` ingests into the queue
 * and checkpoints the cursor, and the ready-set projection is reported. Queue
 * and cursor are reopened every pass, so another writer's progress is always
 * seen. It never dequeues, opens a cycle, or runs an effect.
 *
 * The two stages fail independently: a refused poll must not hide the ready set,
 * and neither may end the attachment.
 */
import type {LaneRuntimeContext} from '../../../contracts/taskRuntime.js';
import {
    CoordinatorQueue, CoordinatorReplay, CursorManager, WatcherPoller, cycleHistoryFromIndex,
    effectEvidenceFromJournal, nodeLaneMutationLock, nodeQueueFileSystem, triggerIngestFromTask,
    type CoordinatorTaskRunner, type QueueClock, type QueueIdFactory
} from '../../lane/coordinator/queue/index.js';
import {coordinatorEventReader, effectEventReader} from './watchJournalReaders.js';
import {
    WATCHER_DISPATCH_DEFERRED, watchTickFailure,
    type WatchMechanicalCycle, type WatchReadySummary, type WatchTickFailure, type WatchTickReport, type WatchTickStage
} from './watchMechanicalContracts.js';
import {routeWatchEvent} from './watchTriggerRouting.js';

export interface ForegroundWatchMechanicalCycleOptions {
    /** Resolved inside each pass, so an unavailable runtime input is a recorded failure, not a refused attachment. */
    readonly context: () => LaneRuntimeContext;
    /** The accepted pack seal queued triggers are bound to. */
    readonly packRevision: () => Promise<string>;
    readonly runner: CoordinatorTaskRunner;
    readonly readySet: {project(): Promise<WatchReadySummary>};
    readonly clock: QueueClock;
    readonly ids: QueueIdFactory;
}

export class ForegroundWatchMechanicalCycle implements WatchMechanicalCycle {
    constructor(private readonly options: ForegroundWatchMechanicalCycleOptions) {}

    async run(cancellation: AbortSignal): Promise<WatchTickReport> {
        const failures: WatchTickFailure[] = [];
        const at = this.options.clock.now().toISOString();
        const poll = await attempt('poll', failures, async () =>
            this.poller(await this.options.packRevision(), cancellation).poll());
        const ready = await attempt('ready-set', failures, () => this.options.readySet.project());
        const dispatchable = ready?.classification === 'unique';
        const heldEffect = (poll?.m0UnhandledEventIds.length ?? 0) > 0;
        return Object.freeze({
            at, poll, ready, failures: Object.freeze(failures),
            deferred: Object.freeze(dispatchable || heldEffect ? [WATCHER_DISPATCH_DEFERRED] : [])
        });
    }

    private poller(packRevision: string, cancellation: AbortSignal): WatcherPoller {
        const {clock, ids, runner} = this.options;
        const context = this.options.context();
        const {laneDir, laneId} = context;
        const durable = {laneDir, laneId, files: nodeQueueFileSystem, lock: nodeLaneMutationLock(laneDir), clock};
        const queue = new CoordinatorQueue(durable);
        const cursor = new CursorManager({...durable, evidence: effectEvidenceFromJournal(laneDir)});
        const history = cycleHistoryFromIndex([coordinatorEventReader(laneDir), effectEventReader(laneDir)]);
        const cancellable: CoordinatorTaskRunner = {run: (invocation) => runner.run({...invocation, cancellation})};
        return new WatcherPoller({
            laneId, queue, cursor, clock, ids,
            replay: new CoordinatorReplay({queue, cursor, history, ids, clock, activePackRevision: () => packRevision}),
            ingest: triggerIngestFromTask(cancellable, context),
            classifier: {classify: (candidate) => {
                const {decisionClass, triggerClass} = routeWatchEvent(candidate);
                return {decisionClass, triggerClass, packRevision};
            }},
            m0Sink: async (candidate) => ({handled: routeWatchEvent(candidate).observed}),
            // Candidates carry no payload, so a blocker's scope and an activated
            // revision are unknown here. `null` queues both as D3 judgments.
            impactScope: () => null,
            activatedRevision: () => null
        });
    }
}

async function attempt<T>(
    stage: WatchTickStage, failures: WatchTickFailure[], run: () => Promise<T>
): Promise<T | null> {
    try {
        return await run();
    } catch (error) {
        failures.push(watchTickFailure(stage, error));
        return null;
    }
}
