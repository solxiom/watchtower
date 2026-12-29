/** Replaces the small state file `wt status` reads. */
import {WATCH_OBSERVER_STATE_PATH, type WatchObserverState} from '../../../../contracts/watchObserver.js';
import {nodeEffectFileSystem} from '../../../effect/index.js';
import {buildLaneFilePath} from '../../../paths/index.js';
import {dirname} from 'node:path';

export function writeObserverState(laneDir: string, state: WatchObserverState): void {
    const path = buildLaneFilePath(laneDir, WATCH_OBSERVER_STATE_PATH);
    const staged = `${path}.${process.pid}.tmp`;
    nodeEffectFileSystem.ensureDirectory(dirname(path));
    nodeEffectFileSystem.remove(staged);
    if (nodeEffectFileSystem.createExclusive(staged, `${JSON.stringify(state)}\n`, 0o644)) nodeEffectFileSystem.renameOver(staged, path);
}
