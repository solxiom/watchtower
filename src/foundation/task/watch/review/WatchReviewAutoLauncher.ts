/**
 * Launches one independent reviewer per handoff, and at most one more when the
 * lane's settings allow a retry. `reviewLaunchJudgement.ts` decides, twice; this
 * class gathers what it needs, applies the effect, and reports.
 */
import type {EffectOutcome} from '../../../../contracts/effects.js';
import type {LaneRuntimeContext} from '../../../../contracts/taskRuntime.js';
import type {JsonObject} from '../../../../contracts/types.js';
import {nodeEffectFileSystem, type EffectClock, type EffectIdFactory, type EffectTaskRunner} from '../../../effect/index.js';
import {lanePinnedDispatchRuntime, type PinnedDispatchRuntime} from '../dispatch/watchDispatchLaunch.js';
import type {DispatchPack} from '../dispatch/watchDispatchPack.js';
import {tmuxSessions} from '../dispatch/watchDispatchRecovery.js';
import type {DispatchLaneBindings} from '../dispatch/watchLaneBindings.js';
import {readAutoReviewEnabled} from './readReviewerRoute.js';
import {judgeReviewLaunch, type ReviewLaunch, type ReviewLaunchQuestion} from './reviewLaunchJudgement.js';
import {recordLaunchedHandoff} from './reviewLaunchState.js';
import {ReviewLaunchRefusal, type WatchReviewLaunchReport} from './watchReviewContracts.js';
import {launchReviewerViaEffect} from './watchReviewEffect.js';
import {batchesAwaitingReview, type ReviewHandoffCandidate} from './watchReviewHandoff.js';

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

/** Everything of a question except the two answers that can change while a launch is prepared. */
type Subject = Omit<ReviewLaunchQuestion, 'live' | 'retry'>;
type Retries = () => ReadonlySet<string>;

const NO_RETRIES: Retries = () => new Set();

export class WatchReviewAutoLauncher {
    constructor(private readonly options: WatchReviewAutoLauncherOptions) {}

    /**
     * `retries` names stuck handoffs the lane's settings let the watcher launch again, also when
     * automatic review is off. It is asked again under the lane lock.
     */
    async run(context: LaneRuntimeContext, polled: boolean, retries: Retries = NO_RETRIES): Promise<readonly WatchReviewLaunchReport[]> {
        if (!polled) return [];
        const {laneDir, laneId} = context;
        const enabled = readAutoReviewEnabled(laneDir);
        const retried = retries();
        if (!enabled && retried.size === 0) return [];
        const candidates = batchesAwaitingReview(laneDir, laneId).filter(({batchId}) => enabled || retried.has(batchId));
        if (candidates.length === 0) return [];
        const [pack, bindings] = [await this.options.pack(), this.options.bindings()];
        const accepts = this.options.accepts ?? ((lane, parameters) => lanePinnedDispatchRuntime.accepts(lane, parameters));
        const reports: WatchReviewLaunchReport[] = [];
        for (const candidate of candidates) reports.push(await this.launchOne({context, candidate, pack, bindings, accepts}, retries));
        return reports;
    }

    private async launchOne(subject: Subject, retries: Retries): Promise<WatchReviewLaunchReport> {
        const {context, candidate} = subject;
        const {batchId} = candidate;
        try {
            const launch = await this.judge(subject, retries);
            const outcome = await launchReviewerViaEffect({context, ...candidate, ...launch, cycleId: this.options.ids.nextEventId()}, {
                files: nodeEffectFileSystem, clock: this.options.clock, ids: this.options.ids, runner: this.options.runner,
                actions: this.options.runtime.actions(context), target: this.options.runtime.target(context),
                revalidate: async () => { requireSameLaunch(launch, await this.judge(subject, retries)); }
            });
            return settle(context, candidate, launch, outcome);
        } catch (error) {
            if (!(error instanceof ReviewLaunchRefusal)) throw error;
            return report(batchId, error.status, error.session, error.reason);
        }
    }

    private async judge(subject: Subject, retries: Retries): Promise<ReviewLaunch> {
        let live: readonly string[];
        try {
            live = await (this.options.sessions ?? tmuxSessions)(subject.context);
        } catch {
            throw new ReviewLaunchRefusal('refused', 'WATCH_REVIEW_LAUNCH_FAILED');
        }
        return judgeReviewLaunch({...subject, live, retry: retries().has(subject.candidate.batchId)});
    }
}

/** What is about to start must be what was planned, down to the account and the attempt. */
function requireSameLaunch(planned: ReviewLaunch, current: ReviewLaunch): void {
    if (planned.attempt === current.attempt && JSON.stringify(planned.parameters) === JSON.stringify(current.parameters)) return;
    throw new ReviewLaunchRefusal('refused', 'WATCH_REVIEW_STATE_CHANGED');
}

function settle(
    {laneDir}: LaneRuntimeContext, {batchId, handoffEventId}: ReviewHandoffCandidate, {parameters, settled}: ReviewLaunch, outcome: EffectOutcome
): WatchReviewLaunchReport {
    const session = String(parameters.session);
    if (outcome.status === 'applied') {
        // A crash before this line loses only the session's name; the effect journal already counts the attempt.
        recordLaunchedHandoff(laneDir, batchId, handoffEventId, session);
        return settled.length === 0 ? report(batchId, 'launched', session, null)
            : {...report(batchId, 'launched', session, 'WATCH_REVIEW_SESSION_STALE'), staleSessions: settled};
    }
    if (outcome.status === 'uncertain') return report(batchId, 'refused', session, 'WATCH_REVIEW_LAUNCH_UNCERTAIN');
    if (outcome.status === 'replayed') {
        return outcome.recordedOutcome.payload.phase === 'verified' ? report(batchId, 'skipped', session, 'WATCH_REVIEW_ALREADY_LAUNCHED')
            : report(batchId, 'refused', session, 'WATCH_REVIEW_LAUNCH_FAILED');
    }
    return report(batchId, 'refused', session, outcome.reason === 'EFFECT_POSTCONDITION_FAILED' ? 'WATCH_REVIEW_LAUNCH_FAILED' : outcome.reason);
}

function report(
    batchId: string, status: WatchReviewLaunchReport['status'], session: string | null, reason: string | null
): WatchReviewLaunchReport {
    return Object.freeze({batchId, status, session, reason});
}
