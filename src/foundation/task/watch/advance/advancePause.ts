/**
 * The operator's pause (`state/lane-advance-pause.json`). A file that cannot be
 * read or understood counts as a pause, because only a person can say otherwise.
 */
import {dirname} from 'node:path';
import {nodeEffectFileSystem} from '../../../effect/index.js';
import {buildLaneFilePath} from '../../../paths/index.js';
import {boundedText, type AdvancePause} from './laneAdvanceContracts.js';

export const ADVANCE_PAUSE_PATH = 'state/lane-advance-pause.json';
const MAX_BYTES = 4096;

export function readAdvancePause(laneDir: string): AdvancePause | null {
    const read = nodeEffectFileSystem.readText(buildLaneFilePath(laneDir, ADVANCE_PAUSE_PATH), MAX_BYTES);
    if (read.kind === 'missing') return null;
    let value: unknown = null;
    if (read.kind === 'text') {
        try { value = JSON.parse(read.text); } catch { value = null; }
    }
    if (typeof value !== 'object' || value === null) return {reason: 'The pause file is unreadable.', at: null};
    const {paused, reason, at} = value as {readonly paused?: unknown; readonly reason?: unknown; readonly at?: unknown};
    if (paused === false) return null;
    return {reason: typeof reason === 'string' ? boundedText(reason) : 'No reason was recorded.', at: typeof at === 'string' ? boundedText(at) : null};
}

export function writeAdvancePause(laneDir: string, reason: string, now: Date): AdvancePause {
    const path = buildLaneFilePath(laneDir, ADVANCE_PAUSE_PATH);
    const pause = {reason: boundedText(reason), at: now.toISOString()};
    const staged = `${path}.${process.pid}.tmp`;
    nodeEffectFileSystem.ensureDirectory(dirname(path));
    nodeEffectFileSystem.remove(staged);
    nodeEffectFileSystem.createExclusive(staged, `${JSON.stringify({paused: true, ...pause})}\n`, 0o644);
    nodeEffectFileSystem.renameOver(staged, path);
    return pause;
}

export function clearAdvancePause(laneDir: string): void {
    nodeEffectFileSystem.remove(buildLaneFilePath(laneDir, ADVANCE_PAUSE_PATH));
}
