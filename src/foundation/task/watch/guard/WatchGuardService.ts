/**
 * `wt watch guard ack`: an operator takes over one guarded session.
 *
 * The edge is released, so the observer stops judging that session. No worker,
 * session, authorization, or batch state changes.
 */
import {createWatchtowerError} from '../../../../contracts/index.js';
import {isGuarding, type DispatchEdge} from '../../../../contracts/watchDispatchEdges.js';
import {RelevantLaneDiscovery, selectLane} from '../../../discovery/index.js';
import type {WatchPreflightQuery} from '../WatchPreflight.js';
import {releasedEdge} from './DispatchEdgeLedger.js';
import {appendDispatchEdge, readDispatchEdges} from './dispatchEdgeFile.js';

export interface GuardAckResult {
    readonly edge: DispatchEdge;
    /** `false` when the edge had already been released. */
    readonly changed: boolean;
}

export class WatchGuardService {
    constructor(
        private readonly discovery: Pick<RelevantLaneDiscovery, 'discover'> = new RelevantLaneDiscovery(),
        private readonly clock: {now(): Date} = {now: () => new Date()}
    ) {}

    acknowledge(query: WatchPreflightQuery, edgeId: string): GuardAckResult {
        const {laneDir, slug} = selectLane(this.discovery.discover(query).lanes, query);
        const edge = readDispatchEdges(laneDir).find((candidate) => candidate.edgeId === edgeId);
        if (edge === undefined) {
            throw createWatchtowerError('ERR_INVALID_ARGUMENT', {
                operation: 'acknowledge dispatch guard', target: edgeId,
                remediation: `Name an edge of lane ${slug}: dispatchEdgeId in WATCH_OPERATOR_ATTENTION or in wt status --json.`
            });
        }
        if (!isGuarding(edge)) return {edge, changed: false};
        const released = releasedEdge(edge, 'operator-ack', this.clock.now().toISOString());
        appendDispatchEdge(laneDir, released);
        return {edge: released, changed: true};
    }
}
