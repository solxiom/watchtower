import type {LaneRuntimeContext} from '../../../../contracts/taskRuntime.js';
import type {JsonObject} from '../../../../contracts/types.js';
import {nodeEffectFileSystem, type EffectClock, type EffectIdFactory, type EffectTaskRunner} from '../../../effect/index.js';
import {readWorkerRoute} from '../dispatch/watchDispatchAuthority.js';
import type {DispatchPack} from '../dispatch/watchDispatchPack.js';
import {lanePinnedDispatchRuntime, type PinnedDispatchRuntime} from '../dispatch/watchDispatchLaunch.js';
import {tmuxSessions} from '../dispatch/watchDispatchRecovery.js';
import type {DispatchLaneBindings} from '../dispatch/watchLaneBindings.js';
import {batchesAwaitingReview} from './watchReviewHandoff.js';
import {readReviewSessions} from './reviewSessions.js';
import {reviewerLaunchParameters} from './watchReviewLaunchParams.js';
import {readAutoReviewEnabled, readReviewerRoute} from './readReviewerRoute.js';
import {recordLaunchedHandoff, readLaunchedHandoff} from './reviewLaunchState.js';
import type {WatchReviewLaunchReport} from './watchReviewContracts.js';
import {launchReviewerViaEffect, reviewLaunchSucceeded} from './watchReviewEffect.js';

export interface WatchReviewAutoLauncherOptions {
    readonly pack: () => Promise<DispatchPack>;
    readonly bindings: () => DispatchLaneBindings;
    readonly runtime: PinnedDispatchRuntime;
    readonly runner: EffectTaskRunner;
    readonly clock: EffectClock;
    readonly ids: EffectIdFactory;
    readonly sessions?: (context: LaneRuntimeContext) => Promise<readonly string[]>;
    /** Whether the lane's pinned runtime can launch a reviewer. */
    readonly accepts?: (context: LaneRuntimeContext, parameters: JsonObject) => boolean;
}

const NO_RETRIES: ReadonlySet<string> = new Set();

export class WatchReviewAutoLauncher {
    /** Handoffs already launched again. A second lost reviewer is left to a person. */
    private readonly retried = new Set<string>();
    /** A first effect attempt failed without recording idempotency spend success. */
    private readonly failedHandoffs = new Set<string>();

    constructor(private readonly options: WatchReviewAutoLauncherOptions) {}

    /**
     * `retries` names stuck handoffs the lane's settings let the watcher launch again, also when
     * automatic review is off. A live session of this handoff, or one that may still be reviewing an
     * earlier handoff, prevents a second one. A session that already gave its verdict does not.
     */
    async run(
        context: LaneRuntimeContext, polled: boolean, retries: ReadonlySet<string> = NO_RETRIES
    ): Promise<readonly WatchReviewLaunchReport[]> {
        if (!polled) return [];
        const {laneDir, laneId} = context;
        const enabled = readAutoReviewEnabled(laneDir);
        if (!enabled && retries.size === 0) return [];
        const candidates = batchesAwaitingReview(laneDir, laneId).filter(({batchId}) => enabled || retries.has(batchId));
        if (candidates.length === 0) return [];
        let sessions: readonly string[];
        try {
            sessions = await (this.options.sessions ?? tmuxSessions)(context);
        } catch {
            return candidates.map(({batchId}) => report(batchId, 'refused', null, 'WATCH_REVIEW_LAUNCH_FAILED'));
        }
        const pack = await this.options.pack();
        const bindings = this.options.bindings();
        const reports: WatchReviewLaunchReport[] = [];
        for (const candidate of candidates) {
            reports.push(await this.launchOne(context, candidate, pack, bindings, sessions, retries.has(candidate.batchId)));
        }
        return reports;
    }

    private async launchOne(
        context: LaneRuntimeContext, candidate: {readonly batchId: string; readonly handoffEventId: string},
        pack: DispatchPack, bindings: DispatchLaneBindings, sessions: readonly string[], retry: boolean
    ): Promise<WatchReviewLaunchReport> {
        const {batchId, handoffEventId} = candidate;
        const {current, settled, unsettled} = readReviewSessions({
            laneDir: context.laneDir, laneId: context.laneId, tmuxPrefix: bindings.tmuxPrefix, batchId, handoffEventId, live: sessions
        });
        const occupied = current ?? unsettled[0];
        if (occupied !== undefined) return report(batchId, 'skipped', occupied, 'WATCH_REVIEW_SESSION_LIVE');
        const again = readLaunchedHandoff(context.laneDir, batchId) === handoffEventId;
        if (again && (!retry || this.retried.has(handoffEventId))) {
            return report(batchId, 'skipped', null, 'WATCH_REVIEW_ALREADY_LAUNCHED');
        }
        const reviewerRoute = readReviewerRoute(context.laneDir, batchId);
        if (reviewerRoute === null) return report(batchId, 'refused', null, 'WATCH_REVIEW_ROUTE_MISSING');
        let implementerRoute;
        try {
            implementerRoute = readWorkerRoute(context.laneDir, batchId);
        } catch {
            return report(batchId, 'refused', null, 'WATCH_REVIEW_IMPLEMENTER_ROUTE_MISSING');
        }
        if (implementerRoute.osUser === reviewerRoute.osUser) {
            return report(batchId, 'refused', null, 'WATCH_REVIEW_SAME_OS_USER');
        }
        let parameters: JsonObject;
        try {
            parameters = reviewerLaunchParameters(batchId, handoffEventId, reviewerRoute, pack, bindings) as JsonObject;
        } catch {
            return report(batchId, 'refused', null, 'WATCH_REVIEW_PACK_MISSING');
        }
        if (!(this.options.accepts ?? defaultAccepts)(context, parameters)) {
            return report(batchId, 'refused', null, 'WATCH_REVIEW_RUNTIME_UNSUPPORTED');
        }
        const session = String(parameters.session);
        const retryAttempt = retry && (again || this.failedHandoffs.has(handoffEventId));
        const attempt = retryAttempt ? 2 : 1;
        const cycleId = this.options.ids.nextEventId();
        const outcome = await launchReviewerViaEffect(
            context, batchId, handoffEventId, parameters, cycleId, attempt, {
                files: nodeEffectFileSystem, clock: this.options.clock, ids: this.options.ids, runner: this.options.runner,
                actions: this.options.runtime.actions(context), target: this.options.runtime.target(context)
            }
        );
        if (!reviewLaunchSucceeded(outcome)) {
            if (retry) this.failedHandoffs.add(handoffEventId);
            const reason = outcome.status === 'refused' ? outcome.reason : 'WATCH_REVIEW_LAUNCH_FAILED';
            return report(batchId, 'refused', session, reason === 'EFFECT_POSTCONDITION_FAILED' ? 'WATCH_REVIEW_LAUNCH_FAILED' : reason);
        }
        this.failedHandoffs.delete(handoffEventId);
        recordLaunchedHandoff(context.laneDir, batchId, handoffEventId, session);
        if (again || retryAttempt) this.retried.add(handoffEventId);
        return settled.length === 0 ? report(batchId, 'launched', session, null)
            : {...report(batchId, 'launched', session, 'WATCH_REVIEW_SESSION_STALE'), staleSessions: settled};
    }
}

function defaultAccepts(context: LaneRuntimeContext, parameters: JsonObject): boolean {
    return lanePinnedDispatchRuntime.accepts(context, parameters);
}

function report(
    batchId: string, status: WatchReviewLaunchReport['status'], session: string | null, reason: string | null
): WatchReviewLaunchReport {
    return Object.freeze({batchId, status, session, reason});
}