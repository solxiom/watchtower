/**
 * What the words of the model plan launch.
 *
 * A plan says "`codex-impl-a`, Codex Luna medium"; only the operator can say which
 * account, CLI, and model identifier that is. Both words must match an entry of
 * `coordinator/endpoints.json` exactly. Nothing is guessed, because a guess would
 * start a paid agent.
 */
import type {WorkerRoute} from '../../../../../contracts/workerRoutes.js';
import {ENDPOINT_REGISTRY_PATH, readEndpointRegistry} from '../../dispatch/endpointProfiles.js';
import {planModelText, unplanned, type PlannedRow} from './modelPlanTable.js';

/** File order is the operator's preference. `excludedUser` is the account that must not review its own work. */
export function resolvePlannedRoute(laneDir: string, batchId: string, row: PlannedRow, excludedUser: string | null): WorkerRoute {
    const registry = readEndpointRegistry(laneDir);
    if (registry === null) throw unplanned(`The lane has no ${ENDPOINT_REGISTRY_PATH}, so the words of model-plan.md name no endpoint.`);
    const matches = registry.filter(({account, planModel}) => row.accounts.includes(account) && planModelText(planModel) === row.model);
    const words = `${row.accounts.join(' or ')} with "${row.model}"`;
    if (matches.length === 0) throw unplanned(`${batchId} is planned for ${words}, and ${ENDPOINT_REGISTRY_PATH} has no such endpoint.`);
    const usable = matches.find(({profile}) => profile.osUser !== excludedUser);
    if (usable === undefined) throw unplanned(`${batchId}: every reviewer endpoint for ${words} runs as its implementer's account ${excludedUser}.`);
    return {batchId, ...usable.profile};
}
