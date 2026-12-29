/**
 * Collects what the rules judge about one batch in flight: whose turn the durable
 * journals say it is, that worker's current route, and its tmux session as the
 * watching account sees it. Every read is bounded and nothing is written.
 */
import type {DispatchEdge, GuardedRole} from '../../../../contracts/watchDispatchEdges.js';
import type {BatchGovernance} from '../guard/batchGovernance.js';
import {workerSessionName} from '../dispatch/watchDispatchLaunch.js';
import {WORKER_ROUTES_PATH} from '../dispatch/watchDispatchAuthority.js';
import {REVIEWER_ROUTES_PATH} from '../review/readReviewerRoute.js';
import {readReviewSessions, type ReviewSessions} from '../review/reviewSessions.js';
import type {BatchEvidence, SessionEvidence} from './batchEvidence.js';
import {readRouteEvidence} from './observeRoute.js';
import {paneTail} from './paneEvidence.js';

export interface ObserveEvidenceOptions {
    readonly laneDir: string;
    readonly laneId: string;
    readonly laneSlug: string;
    readonly tmuxPrefix: () => string;
    readonly governance: (batchId: string) => BatchGovernance;
    readonly edge: (batchId: string, role: GuardedRole, causationId: string) => DispatchEdge | null;
    /** Two read-only tmux questions, answered for the watching account. */
    readonly sessions: {listSessionNames(): Promise<readonly string[]>};
    readonly panes: {captureVisiblePane(session: string): Promise<string>};
}

interface Inspected extends Pick<BatchEvidence, 'session' | 'otherReviewers'> {
    readonly tmux: SessionEvidence;
}

const NO_OTHERS: BatchEvidence['otherReviewers'] = {settled: [], unsettled: []};

export class ObserveEvidenceReader {
    constructor(private readonly options: ObserveEvidenceOptions) {}

    async read(batchId: string, tailBytes: number, reviewRefusal: string | null): Promise<BatchEvidence> {
        const {laneDir, laneSlug} = this.options;
        const governance = this.options.governance(batchId);
        const {implementer, launch} = governance;
        const role: GuardedRole = implementer?.type === 'handoff' ? 'reviewer' : 'implementer';
        const causationId = role === 'reviewer' ? implementer?.eventId : launch?.eventId;
        const edge = causationId === undefined ? null : this.options.edge(batchId, role, causationId);
        const inspected = await this.inspect(batchId, role === 'reviewer' ? implementer?.eventId ?? null : null, edge, tailBytes);
        return {
            laneSlug, batchId, role, governance, edge, reviewRefusal, ...inspected,
            route: readRouteEvidence(laneDir, role === 'reviewer' ? REVIEWER_ROUTES_PATH : WORKER_ROUTES_PATH, batchId)
        };
    }

    private async inspect(batchId: string, handoffEventId: string | null, edge: DispatchEdge | null, tailBytes: number): Promise<Inspected> {
        const {sessions, panes, tmuxPrefix} = this.options;
        let session = handoffEventId === null ? workerSessionName(tmuxPrefix(), batchId) : edge?.downstream.session ?? null;
        let otherReviewers = NO_OTHERS;
        try {
            const live = await sessions.listSessionNames();
            const reviewers = handoffEventId === null ? null : this.reviewers(batchId, handoffEventId, live);
            if (reviewers !== null) otherReviewers = {settled: reviewers.settled, unsettled: reviewers.unsettled};
            const found = reviewers !== null ? reviewers.current : session !== null && live.includes(session) ? session : null;
            if (found === null) return {session, otherReviewers, tmux: {state: 'absent'}};
            session = found;
            return {session, otherReviewers, tmux: {state: 'captured', pane: paneTail(await panes.captureVisiblePane(found), tailBytes)}};
        } catch {
            return {session, otherReviewers, tmux: {state: 'unreadable'}};
        }
    }

    private reviewers(batchId: string, handoffEventId: string, live: readonly string[]): ReviewSessions {
        const {laneDir, laneId, tmuxPrefix} = this.options;
        return readReviewSessions({laneDir, laneId, tmuxPrefix: tmuxPrefix(), batchId, handoffEventId, live});
    }
}
