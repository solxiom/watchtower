/**
 * Dispatch edges: who launched which tmux session, and whether the lane observer
 * still guards it (`docs/spec/v1.md` §11.4, "Dispatch-edge guardianship").
 *
 * The lane file is append-only. Every line is a complete snapshot of one edge and
 * the last one describes it, except that a release is final: a watcher that had
 * not yet read an operator's release cannot undo it. An edge is an observation
 * record. It authorizes nothing and no batch state depends on it.
 */
export const DISPATCH_EDGES_PATH = 'state/watch-dispatch-edges.jsonl';
export const MAX_DISPATCH_EDGES_BYTES = 4 * 1024 * 1024;

/** The watcher writes the first two. The others are reserved for launches it does not make. */
export const DISPATCH_EDGE_KINDS = ['implementer-dispatch', 'reviewer-dispatch', 'observer-dispatch', 'operator-adhoc'] as const;
export type DispatchEdgeKind = typeof DISPATCH_EDGE_KINDS[number];
export type DispatcherRef = 'watch-mechanical' | 'watch-review-launch' | `coordinator-session:${string}`;
export type DispatchGuardStatus = 'active' | 'attention' | 'released';
export type DispatchEdgeRelease = 'handoff' | 'accept' | 'reject' | 'superseded' | 'operator-ack';
export type GuardedRole = 'implementer' | 'reviewer';

export interface DispatchEdge {
    readonly schemaVersion: 1;
    readonly edgeId: string;
    readonly laneId: string;
    readonly kind: DispatchEdgeKind;
    readonly dispatcherRef: DispatcherRef;
    readonly downstream: {
        readonly role: GuardedRole; readonly batchId: string; readonly session: string; readonly osUser: string | null;
    };
    readonly dispatchedAt: string;
    readonly guardSince: string;
    /** The verified launch effect, or the handoff event that a review answers. */
    readonly causationId: string;
    readonly guardStatus: DispatchGuardStatus;
    readonly releasedAt: string | null;
    readonly releaseReason: DispatchEdgeRelease | null;
}

const EDGE_ID = /^edge-[a-f0-9]{16}$/u;
const GUARD_STATUSES: readonly DispatchGuardStatus[] = ['active', 'attention', 'released'];

export function isDispatchEdgeId(value: string): boolean {
    return EDGE_ID.test(value);
}

/** Current edges in the order they were opened. A torn or foreign line is skipped. */
export function foldDispatchEdges(text: string): readonly DispatchEdge[] {
    const edges = new Map<string, DispatchEdge>();
    for (const line of text.split('\n')) {
        const edge = parseEdge(line);
        if (edge !== null && edges.get(edge.edgeId)?.guardStatus !== 'released') edges.set(edge.edgeId, edge);
    }
    return [...edges.values()];
}

export function isGuarding({guardStatus}: DispatchEdge): boolean {
    return guardStatus !== 'released';
}

/** The newest edge of one role in one batch, released or not. */
export function latestEdge(edges: readonly DispatchEdge[], batchId: string, role: GuardedRole): DispatchEdge | null {
    return edges.filter(({downstream}) => downstream.batchId === batchId && downstream.role === role).at(-1) ?? null;
}

function parseEdge(line: string): DispatchEdge | null {
    let value: unknown;
    try { value = JSON.parse(line); } catch { return null; }
    if (!isRecord(value) || !isRecord(value.downstream)) return null;
    const {downstream} = value;
    const texts = [value.laneId, value.dispatcherRef, value.dispatchedAt, value.guardSince, value.causationId, downstream.batchId, downstream.session];
    const valid = value.schemaVersion === 1 && typeof value.edgeId === 'string' && isDispatchEdgeId(value.edgeId)
        && texts.every((text) => typeof text === 'string') && DISPATCH_EDGE_KINDS.some((kind) => kind === value.kind)
        && GUARD_STATUSES.some((status) => status === value.guardStatus)
        && (downstream.role === 'implementer' || downstream.role === 'reviewer');
    return valid ? value as unknown as DispatchEdge : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
