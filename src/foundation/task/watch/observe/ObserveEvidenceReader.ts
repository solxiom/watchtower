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
import type {BatchEvidence, SessionEvidence} from './batchEvidence.js';
import {readRouteEvidence} from './observeRoute.js';
import {paneTail} from './paneEvidence.js';

export interface ObserveEvidenceOptions {
    readonly laneDir: string;
    readonly laneSlug: string;
    readonly tmuxPrefix: () => string;
    readonly governance: (batchId: string) => BatchGovernance;
    readonly edge: (batchId: string, role: GuardedRole, causationId: string) => DispatchEdge | null;
    /** Two read-only tmux questions, answered for the watching account. */
    readonly sessions: {listSessionNames(): Promise<readonly string[]>};
    readonly panes: {captureVisiblePane(session: string): Promise<string>};
}

export class ObserveEvidenceReader {
    constructor(private readonly options: ObserveEvidenceOptions) {}

    async read(batchId: string, tailBytes: number, reviewRefusal: string | null): Promise<BatchEvidence> {
        const {laneDir, laneSlug} = this.options;
        const governance = this.options.governance(batchId);
        const {implementer, launch} = governance;
        const role: GuardedRole = implementer?.type === 'handoff' ? 'reviewer' : 'implementer';
        const causationId = role === 'reviewer' ? implementer?.eventId : launch?.eventId;
        const edge = causationId === undefined ? null : this.options.edge(batchId, role, causationId);
        const {session, tmux} = await this.inspect(batchId, role, edge, tailBytes);
        return {
            laneSlug, batchId, role, session, governance, edge, reviewRefusal, tmux,
            route: readRouteEvidence(laneDir, role === 'reviewer' ? REVIEWER_ROUTES_PATH : WORKER_ROUTES_PATH, batchId)
        };
    }

    private async inspect(
        batchId: string, role: GuardedRole, edge: DispatchEdge | null, tailBytes: number
    ): Promise<{readonly session: string | null; readonly tmux: SessionEvidence}> {
        const {sessions, panes, tmuxPrefix} = this.options;
        const expected = role === 'implementer' ? workerSessionName(tmuxPrefix(), batchId) : edge?.downstream.session ?? null;
        let session = expected;
        try {
            const live = await sessions.listSessionNames();
            // An operator may have started the reviewer, possibly under another account.
            const found = expected !== null && live.includes(expected) ? expected
                : role === 'reviewer' ? live.find((name) => name.startsWith(`${tmuxPrefix()}-review-${batchId}-`)) : undefined;
            if (found === undefined) return {session, tmux: {state: 'absent'}};
            session = found;
            return {session, tmux: {state: 'captured', pane: paneTail(await panes.captureVisiblePane(found), tailBytes)}};
        } catch {
            return {session, tmux: {state: 'unreadable'}};
        }
    }
}
