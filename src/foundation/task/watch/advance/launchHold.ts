/**
 * Whether the operator's pause or settings forbid a launch right now.
 *
 * The stage asks early to report well. The answer that binds is the one the
 * dispatcher and the authorizer read under the lane lock, immediately before they
 * journal or write: no decision made earlier in the pass can outlive a pause.
 */
import {LaneAdvanceConfigError, type LaneAdvanceConfig} from '../../../parsing/index.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';
import type {AdvancePause} from './laneAdvanceContracts.js';

export interface LaunchHoldSource {
    readonly config: () => LaneAdvanceConfig;
    readonly pause: () => AdvancePause | null;
}

export function pauseRefusal(pause: () => AdvancePause | null): WatchDispatchRefusal | null {
    const paused = pause();
    return paused === null ? null : new WatchDispatchRefusal('ADVANCE_PAUSED', paused.reason);
}

/** `null` when a launch may start. */
export function launchHold({config, pause}: LaunchHoldSource): WatchDispatchRefusal | null {
    const paused = pauseRefusal(pause);
    if (paused !== null) return paused;
    try {
        const {enabled, dispatch} = config();
        return enabled && !dispatch ? new WatchDispatchRefusal('ADVANCE_DISPATCH_OFF', 'WATCH_LANE_AUTO_DISPATCH is off, so nothing is launched.') : null;
    } catch (error) {
        if (error instanceof LaneAdvanceConfigError) return new WatchDispatchRefusal('ADVANCE_CONFIG_INVALID', error.message);
        throw error;
    }
}
