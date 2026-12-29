/**
 * `coordinator/endpoints.json`: what the words of the model plan launch.
 *
 * A plan says "`codex-impl-a`, Codex Luna medium"; only the operator can say which
 * account, CLI, and model identifier that is. Both words must match an entry
 * exactly. Nothing is guessed, because a guess would start a paid agent.
 */
import {isWorkerRoute, type WorkerRoute} from '../../../../../contracts/workerRoutes.js';
import {readOwnedLaneFile} from '../../dispatch/ownedLaneFile.js';
import {hasDuplicateJsonObjectKey} from '../../../../schemaComposition/jsonDuplicateKeyDetector.js';
import {planModelText, unplanned, type PlannedRow} from './modelPlanTable.js';

export const PLANNED_ENDPOINTS_PATH = 'coordinator/endpoints.json';

interface PlannedEndpoint {
    readonly account: string;
    readonly planModel: string;
    readonly profile: Omit<WorkerRoute, 'batchId'>;
}

/** File order is the operator's preference. `excludedUser` is the account that must not review its own work. */
export function resolvePlannedRoute(laneDir: string, batchId: string, row: PlannedRow, excludedUser: string | null): WorkerRoute {
    const matches = readPlannedEndpoints(laneDir)
        .filter(({account, planModel}) => row.accounts.includes(account) && planModelText(planModel) === row.model);
    const words = `${row.accounts.join(' or ')} with "${row.model}"`;
    if (matches.length === 0) throw unplanned(`${batchId} is planned for ${words}, and ${PLANNED_ENDPOINTS_PATH} has no such endpoint.`);
    const usable = matches.find(({profile}) => profile.osUser !== excludedUser);
    if (usable === undefined) throw unplanned(`${batchId}: every reviewer endpoint for ${words} runs as its implementer's account ${excludedUser}.`);
    return {batchId, ...usable.profile};
}

function readPlannedEndpoints(laneDir: string): readonly PlannedEndpoint[] {
    const text = readOwnedLaneFile(laneDir, PLANNED_ENDPOINTS_PATH);
    if (text === null) throw unplanned(`The lane has no ${PLANNED_ENDPOINTS_PATH}, so the words of model-plan.md name no endpoint.`);
    const value: unknown = hasDuplicateJsonObjectKey(text) ? null : JSON.parse(text);
    const {schemaVersion, endpoints, ...rest} = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    if (schemaVersion !== 1 || !Array.isArray(endpoints) || Object.keys(rest).length > 0) throw invalid();
    return endpoints.map(plannedEndpoint);
}

function plannedEndpoint(value: unknown): PlannedEndpoint {
    const {account, planModel, ...profile} = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    const route = {batchId: 'x', ...profile};
    if (typeof account !== 'string' || typeof planModel !== 'string' || !isWorkerRoute(route) || 'batchId' in profile) throw invalid();
    const {endpointId, osUser, cliAdapterId, model, effort} = route;
    return {account, planModel, profile: {endpointId, osUser, cliAdapterId, model, effort}};
}

function invalid() {
    return unplanned(`${PLANNED_ENDPOINTS_PATH} does not match its closed contract.`);
}
