/** Reads and appends the lane's dispatch edges. */
import {
    DISPATCH_EDGES_PATH, MAX_DISPATCH_EDGES_BYTES, foldDispatchEdges, type DispatchEdge
} from '../../../../contracts/watchDispatchEdges.js';
import {ContainedLaneReadFileStore} from '../../../read/index.js';
import {appendLaneLine} from '../laneReportFile.js';

export function readDispatchEdges(laneDir: string): readonly DispatchEdge[] {
    return foldDispatchEdges(new ContainedLaneReadFileStore().readOptional(laneDir, DISPATCH_EDGES_PATH, MAX_DISPATCH_EDGES_BYTES) ?? '');
}

export function appendDispatchEdge(laneDir: string, edge: DispatchEdge): void {
    appendLaneLine(laneDir, DISPATCH_EDGES_PATH, edge);
}
