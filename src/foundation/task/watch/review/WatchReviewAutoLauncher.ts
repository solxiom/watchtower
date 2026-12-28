import type {LaneRuntimeContext} from '../../../../contracts/taskRuntime.js';
import type {LaneTaskRunner} from '../../runtime/LaneTaskRunner.js';
import type {JsonObject} from '../../../../contracts/types.js';
import {compileSchemaValidator} from '../../runtime/laneTaskSchemaValidation.js';
import {LaneTaskCatalog, nodeRuntimeFileSystem} from '../../runtime/index.js';
import {pinnedTarget} from '../../../index/assembly/IndexBuildEffectAuthority.js';
import {readWorkerRoute} from '../dispatch/watchDispatchAuthority.js';
import type {DispatchPack} from '../dispatch/watchDispatchPack.js';
import {tmuxSessions} from '../dispatch/watchDispatchRecovery.js';
import type {DispatchLaneBindings} from '../dispatch/watchLaneBindings.js';
import {batchesAwaitingReview} from './watchReviewHandoff.js';
import {hasLiveReviewSession, reviewerLaunchParameters} from './watchReviewLaunchParams.js';
import {readAutoReviewEnabled, readReviewerRoute} from './readReviewerRoute.js';
import {recordLaunchedHandoff, readLaunchedHandoff} from './reviewLaunchState.js';
import type {WatchReviewLaunchReport} from './watchReviewContracts.js';

export interface WatchReviewAutoLauncherOptions {
    readonly pack: () => Promise<DispatchPack>;
    readonly bindings: () => DispatchLaneBindings;
    readonly runner: LaneTaskRunner;
}

export class WatchReviewAutoLauncher {
    constructor(private readonly options: WatchReviewAutoLauncherOptions) {}

    async run(context: LaneRuntimeContext, polled: boolean): Promise<readonly WatchReviewLaunchReport[]> {
        if (!polled) return [];
        const {laneDir, laneId} = context;
        if (!readAutoReviewEnabled(laneDir)) return [];
        const candidates = batchesAwaitingReview(laneDir, laneId);
        if (candidates.length === 0) return [];
        let sessions: readonly string[];
        try {
            sessions = await tmuxSessions(context);
        } catch {
            return candidates.map(({batchId}) => report(batchId, 'refused', null, 'WATCH_REVIEW_LAUNCH_FAILED'));
        }
        const pack = await this.options.pack();
        const bindings = this.options.bindings();
        const reports: WatchReviewLaunchReport[] = [];
        for (const candidate of candidates) {
            reports.push(await this.launchOne(context, candidate, pack, bindings, sessions));
        }
        return reports;
    }

    private async launchOne(
        context: LaneRuntimeContext, candidate: {readonly batchId: string; readonly handoffEventId: string},
        pack: DispatchPack, bindings: DispatchLaneBindings, sessions: readonly string[]
    ): Promise<WatchReviewLaunchReport> {
        const {batchId, handoffEventId} = candidate;
        if (hasLiveReviewSession(bindings.tmuxPrefix, batchId, sessions)) {
            return report(batchId, 'skipped', null, 'WATCH_REVIEW_SESSION_LIVE');
        }
        if (readLaunchedHandoff(context.laneDir, batchId) === handoffEventId) {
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
            parameters = reviewerLaunchParameters(batchId, reviewerRoute, pack, bindings) as JsonObject;
        } catch {
            return report(batchId, 'refused', null, 'WATCH_REVIEW_PACK_MISSING');
        }
        if (!acceptsReviewerLaunch(context, parameters)) {
            return report(batchId, 'refused', null, 'WATCH_REVIEW_RUNTIME_UNSUPPORTED');
        }
        const outcome = await this.options.runner.run({actionId: 'effect.dispatchBatch', context, input: parameters});
        const session = typeof parameters.session === 'string' ? parameters.session : null;
        const applied = outcome.outcome === 'completed'
            && typeof outcome.result === 'object' && outcome.result !== null
            && (outcome.result as {applied?: unknown}).applied === true;
        if (!applied) return report(batchId, 'refused', session, 'WATCH_REVIEW_LAUNCH_FAILED');
        recordLaunchedHandoff(context.laneDir, batchId, handoffEventId);
        return report(batchId, 'launched', session, null);
    }
}

function acceptsReviewerLaunch(context: LaneRuntimeContext, parameters: JsonObject): boolean {
    const catalog = LaneTaskCatalog.open(pinnedTarget(context.laneDir, context.runtimeRoot), context.runtimeRoot, nodeRuntimeFileSystem);
    const action = catalog.resolveAction('effect.dispatchBatch');
    const validator = compileSchemaValidator(catalog.readCheckedSchema(action.inputSchema, nodeRuntimeFileSystem));
    return validator?.validate(parameters) === true;
}

function report(
    batchId: string, status: WatchReviewLaunchReport['status'], session: string | null, reason: string | null
): WatchReviewLaunchReport {
    return Object.freeze({batchId, status, session, reason});
}