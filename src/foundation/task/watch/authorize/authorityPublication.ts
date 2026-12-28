/**
 * Publishes authority files under the lane lock, or reports what it would do.
 *
 * `replan` runs again once the lock is held, so the published bytes were judged
 * against the lane state they are written into.
 */
import {EffectExecutionError} from '../../../../contracts/effects.js';
import {acquireEffectLocks, nodeEffectFileSystem} from '../../../effect/index.js';
import {readOwnedLaneFile} from '../dispatch/ownedLaneFile.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';
import type {AuthorityFileOutcome} from './dispatchAuthorizationContracts.js';
import {assertAuthorityPath, writeAuthorityFile} from './laneAuthorityWriter.js';

export function publishAuthority<T>(
    laneDir: string, apply: boolean, preview: T, replan: () => T, contents: (plan: T) => readonly {readonly path: string; readonly content: string}[]
): {readonly plan: T; readonly files: readonly AuthorityFileOutcome[]} {
    for (const {path} of contents(preview)) assertAuthorityPath(laneDir, path);
    if (!apply) {
        return {plan: preview, files: contents(preview).map(({path, content}) =>
            ({path, status: readOwnedLaneFile(laneDir, path) === content ? 'unchanged' : 'would-write'}))};
    }
    const lock = lockLane(laneDir);
    try {
        const plan = replan();
        const files = contents(plan).map(({path, content}): AuthorityFileOutcome => {
            if (readOwnedLaneFile(laneDir, path) === content) return {path, status: 'unchanged'};
            writeAuthorityFile(laneDir, path, content);
            return {path, status: 'written'};
        });
        return {plan, files};
    } finally {
        lock.release();
    }
}

function lockLane(laneDir: string): {release(): void} {
    try {
        return acquireEffectLocks(laneDir, ['lane'], nodeEffectFileSystem);
    } catch (error) {
        if (!(error instanceof EffectExecutionError)) throw error;
        throw new WatchDispatchRefusal('DISPATCH_AUTHORIZE_LANE_LOCKED', error.message);
    }
}
