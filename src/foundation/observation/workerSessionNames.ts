/**
 * The tmux session names Watchtower gives implementers and reviewers, and how a
 * live reviewer name is read back. Status and the watcher must agree on them.
 */
import {createHash} from 'node:crypto';

/** The session a dispatched batch runs in (`coordinator-automation.md` §14.1). */
export function batchSessionName(prefix: string, batchId: string): string {
    return `${prefix}-batch-${batchId}`;
}

/** Independent reviewer tmux name, one per handoff (`<prefix>-review-<batchId>-<osUser>-h<8 hex>`). */
export function reviewSessionName(prefix: string, batchId: string, osUser: string, handoffEventId: string): string {
    return `${unboundReviewSessionName(prefix, batchId, osUser)}-${reviewHandoffToken(handoffEventId)}`;
}

/** The name without a handoff, as older releases and operators create it. */
export function unboundReviewSessionName(prefix: string, batchId: string, osUser: string): string {
    return `${prefix}-review-${batchId}-${osUser}`;
}

export function reviewHandoffToken(handoffEventId: string): string {
    return `h${createHash('sha256').update(handoffEventId, 'utf8').digest('hex').slice(0, 8)}`;
}

/** An account name, then optionally the handoff. */
const REVIEW_TAIL = /^-([a-z_][a-z0-9_-]*?)(?:-(h[a-f0-9]{8}))?$/u;

/** Parses a live reviewer session when `batchId` is a known batch id set member. */
export function parseReviewSession(
    prefix: string, sessionName: string, batchIds: ReadonlySet<string>
): {readonly batchId: string; readonly osUser: string; readonly handoffToken: string | null} | null {
    const head = `${prefix}-review-`;
    if (!sessionName.startsWith(head)) return null;
    const tail = sessionName.slice(head.length);
    for (const batchId of [...batchIds].sort((left, right) => right.length - left.length)) {
        if (!tail.startsWith(batchId)) continue;
        const rest = tail.slice(batchId.length);
        if (rest.length === 0) return {batchId, osUser: '', handoffToken: null};
        if (!rest.startsWith('-')) continue;
        const [, osUser, handoffToken = null] = REVIEW_TAIL.exec(rest) ?? [];
        if (osUser !== undefined) return {batchId, osUser, handoffToken};
    }
    return null;
}
