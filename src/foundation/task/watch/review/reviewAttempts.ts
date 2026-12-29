/**
 * What the effect journal proves about the launches of one handoff's reviewer.
 *
 * A handoff has at most two: the first, and one retry that the lane's settings may
 * allow. The journal alone decides which may start, so the bound holds over a
 * restart, a changed route, and a lost `state/review-auto-launch.json`.
 */
import {nodeEffectFileSystem, readEffectJournal} from '../../../effect/index.js';
import {ReviewLaunchRefusal} from './watchReviewContracts.js';

export type ReviewAttempt = 1 | 2;
export type ReviewAttemptState = 'none' | 'failed' | 'verified' | 'in-doubt';
export type ReviewAttempts = Readonly<Record<ReviewAttempt, ReviewAttemptState>>;

export function reviewProposalId(handoffEventId: string, attempt: ReviewAttempt): string {
    return `watch-review:${handoffEventId}:${attempt}`;
}

/** An attempt may have several records of several releases; the least certain of them counts. */
export function readReviewAttempts(laneDir: string, handoffEventId: string): ReviewAttempts {
    const {records} = readEffectJournal(laneDir, nodeEffectFileSystem);
    const stateOf = (attempt: ReviewAttempt): ReviewAttemptState => {
        const last = new Map(records.filter(({causationId}) => causationId === reviewProposalId(handoffEventId, attempt))
            .map(({payload}) => [payload.idempotencyKey, payload.phase]));
        const phases = [...last.values()];
        if (phases.length === 0) return 'none';
        if (phases.some((phase) => phase !== 'failed' && phase !== 'verified')) return 'in-doubt';
        return phases.includes('verified') ? 'verified' : 'failed';
    };
    return {1: stateOf(1), 2: stateOf(2)};
}

/** `noted` is the launch an older release recorded only in its state file. */
export function nextReviewAttempt(attempts: ReviewAttempts, noted: boolean, retry: boolean): ReviewAttempt {
    // An unknown outcome may be a running reviewer, so only a person resolves it.
    if (attempts[1] === 'in-doubt' || attempts[2] === 'in-doubt') throw new ReviewLaunchRefusal('refused', 'WATCH_REVIEW_LAUNCH_UNCERTAIN');
    const last = attempts[2] === 'none' ? attempts[1] : attempts[2];
    if (last === 'none' && !noted) return 1;
    if (attempts[2] === 'none' && retry) return 2;
    throw last === 'failed' ? new ReviewLaunchRefusal('refused', 'WATCH_REVIEW_LAUNCH_FAILED')
        : new ReviewLaunchRefusal('skipped', 'WATCH_REVIEW_ALREADY_LAUNCHED');
}
