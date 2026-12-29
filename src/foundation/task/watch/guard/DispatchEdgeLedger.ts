/**
 * Keeps one durable edge per launch the watcher made, for as long as its worker
 * owes an outcome.
 *
 * Edges are derived from what the lane already records (the verified launch
 * effect, the handoff a review was launched for, and worker events), so a watcher
 * that starts late or was interrupted opens and releases the same edges.
 *
 * An implementer edge ends at `handoff`, a reviewer edge at `accept` or `reject`.
 * `blocked` ends neither: that worker's session is exactly what still needs a
 * guard. A newer launch for the same role supersedes the older edge.
 */
import {createHash} from 'node:crypto';
import {
    isGuarding, latestEdge, type DispatchEdge, type DispatchEdgeRelease, type DispatchGuardStatus, type GuardedRole
} from '../../../../contracts/watchDispatchEdges.js';
import type {BatchGovernance} from './batchGovernance.js';
import {appendDispatchEdge, readDispatchEdges} from './dispatchEdgeFile.js';

/** Where a role's session runs, as the lane records it. */
export interface DownstreamTarget {
    readonly session: string;
    readonly osUser: string | null;
}

export interface DispatchEdgeLedgerOptions {
    readonly laneDir: string;
    readonly laneId: string;
    readonly clock: {now(): Date};
    readonly governance: (batchId: string) => BatchGovernance;
    readonly target: (role: GuardedRole, batchId: string, causationId: string) => DownstreamTarget | null;
    /** The handoff the watcher last launched a reviewer for. */
    readonly reviewedHandoff: (batchId: string) => string | null;
}

interface Opening {
    readonly role: GuardedRole;
    readonly batchId: string;
    readonly causationId: string;
    readonly dispatchedAt: string;
}

export class DispatchEdgeLedger {
    constructor(private readonly options: DispatchEdgeLedgerOptions) {}

    edges(): readonly DispatchEdge[] {
        return readDispatchEdges(this.options.laneDir);
    }

    /** The edge of exactly this launch, released or not. */
    find(batchId: string, role: GuardedRole, causationId: string): DispatchEdge | null {
        const edge = latestEdge(this.edges(), batchId, role);
        return edge?.causationId === causationId ? edge : null;
    }

    /** `relaunched` names batches whose reviewer this pass launched, which a repeated handoff id cannot show. */
    reconcile(batchIds: readonly string[], relaunched: ReadonlySet<string>): void {
        const guarded = this.edges().filter(isGuarding).map(({downstream}) => downstream.batchId);
        for (const batchId of new Set([...guarded, ...batchIds])) this.reconcileBatch(batchId, relaunched.has(batchId));
    }

    /** A look at a guarded session either raises attention or clears it. A released edge never changes. */
    mark(edgeId: string, guardStatus: Exclude<DispatchGuardStatus, 'released'>): void {
        const edge = this.edges().find((candidate) => candidate.edgeId === edgeId);
        if (edge !== undefined && isGuarding(edge) && edge.guardStatus !== guardStatus) this.append({...edge, guardStatus});
    }

    private reconcileBatch(batchId: string, relaunched: boolean): void {
        const {launch, implementer, reviewer} = this.options.governance(batchId);
        if (launch !== null) this.open({role: 'implementer', batchId, causationId: launch.eventId, dispatchedAt: launch.at}, false);
        if (implementer?.type !== 'handoff') return;
        this.release(batchId, 'implementer', 'handoff');
        if (this.options.reviewedHandoff(batchId) === implementer.eventId) {
            this.open({role: 'reviewer', batchId, causationId: implementer.eventId, dispatchedAt: this.now()}, relaunched);
        }
        if (reviewer?.type === 'accept' || reviewer?.type === 'reject') this.release(batchId, 'reviewer', reviewer.type);
    }

    private open(opening: Opening, again: boolean): void {
        const {role, batchId, causationId, dispatchedAt} = opening;
        const edges = this.edges();
        const known = edges.filter((edge) => edge.causationId === causationId && edge.downstream.role === role).length;
        const target = this.options.target(role, batchId, causationId);
        if ((known > 0 && !again) || target === null) return;
        this.release(batchId, role, 'superseded');
        // A new implementer launch also ends any wait for the previous attempt's review.
        if (role === 'implementer') this.release(batchId, 'reviewer', 'superseded');
        const kind = role === 'implementer' ? 'implementer-dispatch' : 'reviewer-dispatch';
        this.append({
            schemaVersion: 1, edgeId: edgeId(kind, causationId, known), laneId: this.options.laneId, kind,
            dispatcherRef: role === 'implementer' ? 'watch-mechanical' : 'watch-review-launch',
            downstream: {role, batchId, ...target}, dispatchedAt, guardSince: this.now(), causationId,
            guardStatus: 'active', releasedAt: null, releaseReason: null
        });
    }

    private release(batchId: string, role: GuardedRole, reason: DispatchEdgeRelease): void {
        const edge = latestEdge(this.edges(), batchId, role);
        if (edge !== null && isGuarding(edge)) this.append(releasedEdge(edge, reason, this.now()));
    }

    private append(edge: DispatchEdge): void {
        appendDispatchEdge(this.options.laneDir, edge);
    }

    private now(): string {
        return this.options.clock.now().toISOString();
    }
}

export function releasedEdge(edge: DispatchEdge, releaseReason: DispatchEdgeRelease, releasedAt: string): DispatchEdge {
    return {...edge, guardStatus: 'released', releasedAt, releaseReason};
}

/** The same launch gets the same id from any watcher; a second launch for one cause gets the next. */
function edgeId(kind: string, causationId: string, ordinal: number): string {
    return `edge-${createHash('sha256').update(`${kind}\0${causationId}\0${ordinal}`, 'utf8').digest('hex').slice(0, 16)}`;
}
