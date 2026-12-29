/**
 * The observer's one way to a durable effect: the same mutation boundary as
 * `wt coordinator escalate --reason=<text>`.
 *
 * That boundary spends an authorization a coordinator wrote in advance, for this
 * exact reason text. Without one it refuses, so an observation can ask for an
 * escalation but cannot authorize it.
 */
import type {DiscoveredLane} from '../../discovery/index.js';
import {
    createDefaultCoordinatorMutationComposition, type CoordinatorMutationComposition
} from '../../lane/coordinator/mutation/index.js';
import type {EscalationOutcome} from './observe/watchAttentionContracts.js';

export type WatchEscalation = (reason: string) => Promise<EscalationOutcome>;

export function createWatchEscalation(
    {controlHome, laneId}: Pick<DiscoveredLane, 'controlHome' | 'laneId'>,
    compose: () => CoordinatorMutationComposition = createDefaultCoordinatorMutationComposition
): WatchEscalation {
    return async (reason) => {
        try {
            const {authority, requestSource} = compose();
            const resolved = requestSource.resolve(controlHome, {
                operation: 'escalate', subject: '', reason, dryRun: false, workspace: controlHome, lane: laneId
            });
            if (!resolved.ok) return {status: 'refused', reason: resolved.reason};
            const result = await authority.apply(resolved.request);
            if (result.ok) return {status: 'applied', reason: null};
            return {status: result.reason === 'COORDINATOR_MUTATION_EFFECT_UNCERTAIN' ? 'uncertain' : 'refused', reason: result.reason};
        } catch (error) {
            const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
            // Whether the effect started is not known here.
            return {status: 'uncertain', reason: typeof code === 'string' ? code : 'ERR_INTERNAL'};
        }
    };
}
