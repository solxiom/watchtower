/** The capsule a lane already holds, and whether a repeated request may keep its bytes. */
import {parseAuthorizationCapsule} from '../../../index/assembly/IndexBuildAuthorizationSource.js';
import {readOwnedLaneFile} from '../dispatch/ownedLaneFile.js';
import {WATCH_DISPATCH_CAPSULE_PATH} from '../dispatch/watchDispatchAuthority.js';
import {composeCapsule, type CapsuleInput} from './dispatchCapsule.js';
import {assertAuthorityPath} from './laneAuthorityWriter.js';

export interface InstalledCapsule {
    readonly text: string;
    readonly proposalId: string;
    readonly expiresAt: string;
    readonly recordedAt: string;
}

/** `null` also for a capsule that no longer parses: it authorizes nothing and is replaced. */
export function readInstalledCapsule(laneDir: string): InstalledCapsule | null {
    assertAuthorityPath(laneDir, WATCH_DISPATCH_CAPSULE_PATH);
    const text = readOwnedLaneFile(laneDir, WATCH_DISPATCH_CAPSULE_PATH);
    if (text === null) return null;
    try {
        const {proposal, state} = parseAuthorizationCapsule(text, WATCH_DISPATCH_CAPSULE_PATH);
        return {text, proposalId: proposal.proposalId, expiresAt: proposal.expiresAt, recordedAt: state.now};
    } catch {
        return null;
    }
}

/** The installed bytes, when the same request made them and they have not expired. */
export function reusableCapsule(input: CapsuleInput, installed: InstalledCapsule | null, now: Date): string | null {
    if (installed === null || Date.parse(installed.expiresAt) <= now.getTime()) return null;
    return composeCapsule(input, new Date(installed.recordedAt)) === installed.text ? installed.text : null;
}
