/** `coordinator/dispatch-routes.json`: the routes an operator states for named batches, ahead of the model plan. */
import {isWorkerRoute, type WorkerRoute} from '../../../../contracts/workerRoutes.js';
import {hasDuplicateJsonObjectKey} from '../../../schemaComposition/index.js';
import {readOwnedLaneFile} from './ownedLaneFile.js';

export const DISPATCH_ROUTES_PATH = 'coordinator/dispatch-routes.json';

export interface DispatchRoutes {
    readonly implementers: readonly WorkerRoute[];
    readonly reviewers: readonly WorkerRoute[];
}

/** An absent document states no route; one outside its closed contract throws. */
export function readDispatchRoutes(laneDir: string): DispatchRoutes {
    const text = readOwnedLaneFile(laneDir, DISPATCH_ROUTES_PATH);
    if (text === null) return {implementers: [], reviewers: []};
    const value: unknown = hasDuplicateJsonObjectKey(text) ? null : JSON.parse(text);
    const {schemaVersion, implementers, reviewers, ...rest} = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    if (schemaVersion !== 1 || !isRouteList(implementers) || !isRouteList(reviewers) || Object.keys(rest).length > 0) {
        throw new Error(`${DISPATCH_ROUTES_PATH} does not match its closed contract.`);
    }
    return {implementers, reviewers};
}

function isRouteList(value: unknown): value is readonly WorkerRoute[] {
    return Array.isArray(value) && value.every(isWorkerRoute);
}
