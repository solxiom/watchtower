/** Replaces one small lane state file so that a reader, or a crash, finds the old bytes or the new ones. */
import {dirname} from 'node:path';
import {nodeEffectFileSystem} from '../../effect/index.js';
import {buildLaneFilePath} from '../../paths/index.js';

export function replaceLaneFile(laneDir: string, relativePath: string, value: object): void {
    const path = buildLaneFilePath(laneDir, relativePath);
    const staged = `${path}.${process.pid}.tmp`;
    nodeEffectFileSystem.ensureDirectory(dirname(path));
    nodeEffectFileSystem.remove(staged);
    if (!nodeEffectFileSystem.createExclusive(staged, `${JSON.stringify(value)}\n`, 0o644)) throw new Error(`${relativePath} could not be staged.`);
    nodeEffectFileSystem.renameOver(staged, path);
    nodeEffectFileSystem.syncDirectory(dirname(path));
}
