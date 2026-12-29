/**
 * Which live reviewer sessions of a batch belong to its governing handoff.
 *
 * A reviewer session outlives its verdict, and nothing ends it automatically, so
 * a live session alone never proves that the current handoff is under review.
 */
import type {WorkerEventRecord} from '../../../../contracts/events.js';
import {nodeEffectFileSystem} from '../../../effect/index.js';
import {readWorkerEventJournal} from '../../../gitAcceptance/index.js';
import {parseReviewSession, reviewHandoffToken} from '../../../status/statusBatchEvidence.js';
import {launchedReviewSession} from './reviewLaunchState.js';

export interface ReviewSessions {
    /** The live session launched for the governing handoff. */
    readonly current: string | null;
    /** Live sessions whose reviewer already answered an earlier handoff. */
    readonly settled: readonly string[];
    /** Other live reviewer sessions. One may still be working and record a verdict. */
    readonly unsettled: readonly string[];
}

export interface ReviewSessionQuery {
    readonly laneDir: string;
    readonly laneId: string;
    readonly tmuxPrefix: string;
    readonly batchId: string;
    readonly handoffEventId: string;
    readonly live: readonly string[];
}

export function readReviewSessions({laneDir, laneId, tmuxPrefix, batchId, handoffEventId, live}: ReviewSessionQuery): ReviewSessions {
    const events = readWorkerEventJournal(laneDir, nodeEffectFileSystem)
        .filter((event) => event.laneId === laneId && event.payload.batch === batchId);
    const answered = answeredBefore(events, handoffEventId);
    const launched = launchedReviewSession(laneDir, tmuxPrefix, batchId, handoffEventId);
    const token = reviewHandoffToken(handoffEventId);
    const sessions = live.flatMap((name) => {
        const parsed = parseReviewSession(tmuxPrefix, name, new Set([batchId]));
        return parsed === null || parsed.osUser === '' ? [] : [{name, handoff: parsed.handoffToken}];
    });
    const current = sessions.find(({name}) => name === launched) ?? sessions.find(({handoff}) => handoff === token);
    const others = sessions.filter((session) => session !== current);
    const isSettled = ({name, handoff}: typeof others[number]) => handoff === null ? answered.sessions.has(name) : answered.handoffs.has(handoff);
    return {
        current: current?.name ?? null,
        settled: others.filter(isSettled).map(({name}) => name),
        unsettled: others.filter((session) => !isSettled(session)).map(({name}) => name)
    };
}

function answeredBefore(events: readonly WorkerEventRecord[], handoffEventId: string): {
    readonly sessions: ReadonlySet<string>; readonly handoffs: ReadonlySet<string>;
} {
    const sessions = new Set<string>();
    const handoffs = new Set<string>();
    let open: string | null = null;
    for (const {eventId, type, payload} of events) {
        if (eventId === handoffEventId) break;
        if (payload.role === 'implementer' && type === 'handoff') open = reviewHandoffToken(eventId);
        if (payload.role !== 'reviewer' || (type !== 'accept' && type !== 'reject')) continue;
        if (typeof payload.session === 'string') sessions.add(payload.session);
        if (open !== null) handoffs.add(open);
    }
    return {sessions, handoffs};
}
