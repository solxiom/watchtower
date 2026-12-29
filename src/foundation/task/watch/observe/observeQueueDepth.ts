/** How many triggers wait in the coordinator queue. Read-only. */
import {nodeQueueFileSystem, readQueueDocument} from '../../../lane/coordinator/queue/index.js';

export function readQueueDepth(laneDir: string, laneId: string): number {
    return readQueueDocument(laneDir, laneId, nodeQueueFileSystem).entries.length;
}
