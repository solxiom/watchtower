/**
 * The operator's pause (`state/lane-advance-pause.json`). A file that cannot be
 * read or understood counts as a pause, because only a person can say otherwise.
 */
import {dirname} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {EffectExecutionError} from '../../../../contracts/effects.js';
import {acquireEffectLocks, nodeEffectFileSystem} from '../../../effect/index.js';
import {buildLaneFilePath} from '../../../paths/index.js';
import {hasDuplicateJsonObjectKey} from '../../../schemaComposition/index.js';
import {boundedText, type AdvancePause} from './laneAdvanceContracts.js';

export const ADVANCE_PAUSE_PATH = 'state/lane-advance-pause.json';
const MAX_BYTES = 4096;
const KEYS = ['paused', 'reason', 'at'];
const LOCK_POLL_MS = 100;
/** Longer than a launch normally holds the lane lock. */
const LOCK_WAIT_MS = 30_000;

export function readAdvancePause(laneDir: string): AdvancePause | null {
    const read = nodeEffectFileSystem.readText(buildLaneFilePath(laneDir, ADVANCE_PAUSE_PATH), MAX_BYTES);
    if (read.kind === 'missing') return null;
    let value: unknown = null;
    if (read.kind === 'text') {
        try { value = hasDuplicateJsonObjectKey(read.text) ? null : JSON.parse(read.text); } catch { value = null; }
    }
    if (typeof value !== 'object' || value === null) return {reason: 'The pause file is unreadable.', at: null};
    const {paused, reason, at} = value as {readonly paused?: unknown; readonly reason?: unknown; readonly at?: unknown};
    const known = Object.keys(value).every((key) => KEYS.includes(key)) && [reason, at].every((text) => text === undefined || typeof text === 'string');
    if (paused === false && known && (at === undefined || !Number.isNaN(Date.parse(at as string)))) return null;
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
    nodeEffectFileSystem.syncDirectory(dirname(path));
    return pause;
}

export function clearAdvancePause(laneDir: string): void {
    const path = buildLaneFilePath(laneDir, ADVANCE_PAUSE_PATH);
    if (nodeEffectFileSystem.readText(path, MAX_BYTES).kind === 'missing') return;
    nodeEffectFileSystem.remove(path);
    nodeEffectFileSystem.syncDirectory(dirname(path));
}

/**
 * Waits until nobody holds the lane lock and runs `step` while holding it. Every
 * launch reads the pause under this lock, so after a pause was written and this
 * returned, no launch that had missed the pause is still under way. `false` when the
 * lock stayed taken; `step` did not run then.
 */
export async function withQuietLane(laneDir: string, step: () => void, waitMs = LOCK_WAIT_MS): Promise<boolean> {
    for (const deadline = Date.now() + waitMs; ;) {
        try {
            const lock = acquireEffectLocks(laneDir, ['lane'], nodeEffectFileSystem);
            try { step(); } finally { lock.release(); }
            return true;
        } catch (error) {
            if (!(error instanceof EffectExecutionError)) throw error;
            if (Date.now() >= deadline) return false;
        }
        await delay(LOCK_POLL_MS);
    }
}
