/** What one look at a batch in flight collected. The rules judge exactly this. */
import type {DispatchEdge, GuardedRole} from '../../../../contracts/watchDispatchEdges.js';
import type {BatchGovernance} from '../guard/batchGovernance.js';
import type {ReviewSessions} from '../review/reviewSessions.js';
import type {RouteEvidence} from './observeRoute.js';
import type {PaneTail} from './paneEvidence.js';

export type SessionEvidence =
    | {readonly state: 'absent'}
    | {readonly state: 'captured'; readonly pane: PaneTail}
    /** tmux did not answer, or the pane could not be read. */
    | {readonly state: 'unreadable'};

export interface BatchEvidence {
    readonly laneSlug: string;
    readonly batchId: string;
    /** Whose turn it is: the reviewer's after a governing handoff, otherwise the implementer's. */
    readonly role: GuardedRole;
    /** `null` when no reviewer session was launched or found for the governing handoff. */
    readonly session: string | null;
    readonly governance: BatchGovernance;
    /** The edge of the governing launch, when the watcher made it. */
    readonly edge: DispatchEdge | null;
    /** Why the latest pass refused to launch this handoff's reviewer. */
    readonly reviewRefusal: string | null;
    /** Live reviewer sessions of this batch that were not launched for the governing handoff. */
    readonly otherReviewers: Pick<ReviewSessions, 'settled' | 'unsettled'>;
    readonly route: RouteEvidence;
    readonly tmux: SessionEvidence;
}
