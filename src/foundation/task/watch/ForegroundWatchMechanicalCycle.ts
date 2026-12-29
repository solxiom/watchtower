/**
 * One bounded, model-free pass of the foreground watcher
 * (`docs/spec/coordinator-automation.md` §14 steps 1–5 and 10, §14.1).
 *
 * It sequences accepted owners and holds no algorithm of its own: the packaged
 * `coordinator.poll-triggers` task scans, `WatcherPoller` ingests into the queue
 * and checkpoints the cursor, each reviewer `accept` it finds goes to the accept
 * applier, the ready-set projection is reported, lane auto-advance may prepare the
 * next batch, and a unique batch is offered to the preauthorized dispatcher. Queue and cursor are reopened
 * every pass, so another writer's progress is always seen. It never dequeues or
 * opens a cycle.
 *
 * The stages fail independently: a refused poll must not hide the ready set, and
 * none may end the attachment. Dispatch alone needs both of the others, because an
 * unread journal may hold the event that forbids it.
 *
 * An optional advisory observer is told what the finished pass saw. One stage asks
 * it one thing: which stuck handoffs the lane's settings let review-launch try
 * again. Its failure changes no outcome.
 */
import type {TriggerCandidate} from '../../../contracts/coordinatorReplay.js';
import type {LaneRuntimeContext} from '../../../contracts/taskRuntime.js';
import {
    CoordinatorQueue, CoordinatorReplay, CursorManager, WatcherPoller, cycleHistoryFromIndex,
    effectEvidenceFromJournal, nodeLaneMutationLock, nodeQueueFileSystem, triggerIngestFromTask,
    type CoordinatorTaskRunner, type QueueClock, type QueueIdFactory
} from '../../lane/coordinator/queue/index.js';
import {concludeAdvance, type AdvanceReport, type LaneAdvance} from './advance/laneAdvanceContracts.js';
import {coordinatorEventReader, effectEventReader} from './watchJournalReaders.js';
import {acceptReport, settlesAccept, type WatchAcceptReport} from './accept/watchAcceptContracts.js';
import {dispatchReport, leavesBatchWaiting, type WatchDispatchReport} from './dispatch/watchDispatchContracts.js';
import {
    WATCHER_ACCEPT_DEFERRED, WATCHER_DISPATCH_DEFERRED, watchTickFailure,
    type WatchMechanicalCycle, type WatchReadySummary, type WatchTickFailure, type WatchTickReport, type WatchTickStage
} from './watchMechanicalContracts.js';
import type {WatchObservePointer, WatchPassObserver} from './observe/watchObserveContracts.js';
import type {WatchReviewAutoLauncher} from './review/WatchReviewAutoLauncher.js';
import type {WatchReviewLaunchReport} from './review/watchReviewContracts.js';
import {routeWatchEvent} from './watchTriggerRouting.js';

export interface ForegroundWatchMechanicalCycleOptions {
    /** Resolved inside each pass, so an unavailable runtime input is a recorded failure, not a refused attachment. */
    readonly context: () => LaneRuntimeContext;
    /** The accepted pack seal queued triggers are bound to. */
    readonly packRevision: () => Promise<string>;
    readonly runner: CoordinatorTaskRunner;
    readonly acceptor: {apply(candidate: TriggerCandidate, context: LaneRuntimeContext, stop?: AbortSignal): Promise<WatchAcceptReport>};
    readonly readySet: {project(): Promise<WatchReadySummary>};
    readonly dispatcher: {dispatch(batchId: string, context: LaneRuntimeContext): Promise<WatchDispatchReport>};
    readonly clock: QueueClock;
    readonly ids: QueueIdFactory;
    readonly observer?: WatchPassObserver;
    /** Prepares the next batch and may hold its launch. Without one, dispatch alone decides. */
    readonly advance?: LaneAdvance;
    readonly reviewLauncher?: WatchReviewAutoLauncher;
}

export class ForegroundWatchMechanicalCycle implements WatchMechanicalCycle {
    constructor(private readonly options: ForegroundWatchMechanicalCycleOptions) {}

    async run(cancellation: AbortSignal): Promise<WatchTickReport> {
        const failures: WatchTickFailure[] = [];
        const accepts: WatchAcceptReport[] = [];
        const at = this.options.clock.now().toISOString();
        const poll = await attempt('poll', failures, async () =>
            this.poller(await this.options.packRevision(), cancellation, accepts).poll());
        const reviewLaunches = await attempt('review-launch', failures, async () =>
            await (this.options.reviewLauncher?.run(this.options.context(), !cancellation.aborted, () => this.reviewRetries()) ?? []));
        const ready = await attempt('ready-set', failures, () => this.options.readySet.project());
        const batchId = ready?.classification === 'unique' ? ready.candidateBatchIds[0] : undefined;
        const advanced = cancellation.aborted ? null
            : await this.options.advance?.prepare({polled: poll !== null, ready, accepts}) ?? {report: null, mayDispatch: true};
        const dispatch = batchId === undefined || cancellation.aborted || advanced?.mayDispatch !== true ? null
            : await attempt('dispatch', failures, () => this.dispatch(batchId, poll !== null));
        const waiting = batchId !== undefined && leavesBatchWaiting(dispatch);
        const advance = advanced === null ? null : concludeAdvance(advanced, dispatch);
        const held = accepts.some((report) => !settlesAccept(report));
        return Object.freeze({
            at, poll, accepts: Object.freeze(accepts), ready, dispatch, failures: Object.freeze(failures),
            deferred: Object.freeze([...held ? [WATCHER_ACCEPT_DEFERRED] : [], ...waiting ? [WATCHER_DISPATCH_DEFERRED] : []]),
            advance: advance ?? undefined,
            observe: this.observe(at, ready, dispatch, reviewLaunches ?? [], advance),
            observerSession: this.options.observer?.agentSession?.() ?? undefined,
            reviewLaunches: reviewLaunches ?? undefined
        });
    }

    private reviewRetries(): ReadonlySet<string> {
        return this.options.observer?.reviewRetries?.() ?? new Set();
    }

    private observe(
        at: string, ready: WatchReadySummary | null, dispatch: WatchDispatchReport | null, reviews: readonly WatchReviewLaunchReport[],
        advance: AdvanceReport | null
    ): WatchObservePointer | undefined {
        try {
            return this.options.observer?.afterPass({
                at, inFlight: ready?.inFlight ?? null, launched: dispatch?.status === 'dispatched' ? dispatch.batchId : null, reviews, advance
            }) ?? undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * Takes no cancellation: aborting a launch midway leaves its outcome unknown. A terminal's
     * Ctrl-C still reaches the task's process group, and that launch is journaled uncertain.
     */
    private async dispatch(batchId: string, polled: boolean): Promise<WatchDispatchReport> {
        return polled ? await this.options.dispatcher.dispatch(batchId, this.options.context())
            : dispatchReport(batchId, 'refused', 'WATCH_DISPATCH_POLL_UNAVAILABLE',
                'The journals could not be polled, so an event that forbids this dispatch may be unread.');
    }

    /** Starts no effect once the attachment is stopping. Of a running one, only a push is ended. */
    private async accept(candidate: TriggerCandidate, context: LaneRuntimeContext, stop: AbortSignal): Promise<WatchAcceptReport> {
        return stop.aborted ? acceptReport(candidate, 'refused', 'WATCH_ACCEPT_STOPPING', 'The attachment is stopping.')
            : await this.options.acceptor.apply(candidate, context, stop);
    }

    private poller(packRevision: string, cancellation: AbortSignal, accepts: WatchAcceptReport[]): WatcherPoller {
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
            m0Sink: async (candidate) => {
                if (routeWatchEvent(candidate).observed) return {handled: true};
                const report = await this.accept(candidate, context, cancellation);
                accepts.push(report);
                return {handled: settlesAccept(report)};
            },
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
