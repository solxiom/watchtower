/**
 * What an endpoint identifier launches: account, CLI, model, and effort.
 *
 * A capsule admits an endpoint by its identifier alone, so one identifier must
 * mean one profile wherever a route is prepared or spent. `coordinator/endpoints.json`
 * decides it. For an identifier that file does not list, every route document of the
 * lane must state the same profile; otherwise nobody can say which one was admitted.
 */
import {isWorkerRoute, type WorkerRoute} from '../../../../contracts/workerRoutes.js';
import type {ValidationContext} from '../../../proposal/index.js';
import {canonicalJson, hasDuplicateJsonObjectKey} from '../../../schemaComposition/index.js';
import {readDispatchRoutes} from './dispatchRoutesDocument.js';
import {readOwnedLaneFile} from './ownedLaneFile.js';
import {WORKER_ROUTES_PATH, parseWorkerRoutes, readWorkerRoute, requireAdmittedEndpoint} from './watchDispatchAuthority.js';
import {WatchDispatchRefusal} from './watchDispatchContracts.js';

export const ENDPOINT_REGISTRY_PATH = 'coordinator/endpoints.json';
const REVIEWER_ROUTES_PATH = 'coordinator/reviewer-routes.json';

export type EndpointProfile = Omit<WorkerRoute, 'batchId'>;

export interface RegisteredEndpoint {
    /** The words `model-plan.md` uses for it. */
    readonly account: string;
    readonly planModel: string;
    readonly profile: EndpointProfile;
}

/** `null` when the lane keeps no registry; throws when it is outside its closed contract. */
export function readEndpointRegistry(laneDir: string): readonly RegisteredEndpoint[] | null {
    const text = readOwnedLaneFile(laneDir, ENDPOINT_REGISTRY_PATH);
    if (text === null) return null;
    const value: unknown = hasDuplicateJsonObjectKey(text) ? null : JSON.parse(text);
    const {schemaVersion, endpoints, ...rest} = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    if (schemaVersion !== 1 || !Array.isArray(endpoints) || Object.keys(rest).length > 0) throw invalid();
    return endpoints.map(registeredEndpoint);
}

/** Refuses a route whose endpoint identifier has, or might have, another meaning in this lane. */
export function requireKnownProfile(laneDir: string, route: WorkerRoute): void {
    const {endpointId, batchId} = route;
    let listed: readonly EndpointProfile[];
    let stated: readonly EndpointProfile[];
    try {
        const same = (profile: EndpointProfile) => profile.endpointId === endpointId;
        listed = (readEndpointRegistry(laneDir) ?? []).map(({profile}) => profile).filter(same);
        stated = listed.length > 0 ? listed : statedRoutes(laneDir).filter(same);
    } catch (error) {
        throw new WatchDispatchRefusal('WATCH_DISPATCH_ROUTE_INVALID', error instanceof Error ? error.message : String(error));
    }
    if (stated.every((other) => profileText(other) === profileText(route))) return;
    throw new WatchDispatchRefusal('WATCH_DISPATCH_ROUTE_PROFILE_MISMATCH', listed.length > 0
        ? `${batchId}: the route for endpoint ${endpointId} differs from ${ENDPOINT_REGISTRY_PATH}.`
        : `${batchId}: the lane's route documents give endpoint ${endpointId} more than one profile; list it in ${ENDPOINT_REGISTRY_PATH}.`);
}

/** The installed route of a batch, if the capsule admits its endpoint and that endpoint means exactly this profile. */
export function readSpendableRoute(laneDir: string, batchId: string, state: ValidationContext): WorkerRoute {
    const route = readWorkerRoute(laneDir, batchId);
    requireAdmittedEndpoint(route, state);
    requireKnownProfile(laneDir, route);
    return route;
}

function statedRoutes(laneDir: string): readonly WorkerRoute[] {
    const installed = [WORKER_ROUTES_PATH, REVIEWER_ROUTES_PATH].flatMap((path) => {
        const text = readOwnedLaneFile(laneDir, path);
        return text === null ? [] : parseWorkerRoutes(text);
    });
    const {implementers, reviewers} = readDispatchRoutes(laneDir);
    return [...installed, ...implementers, ...reviewers];
}

function profileText({endpointId, osUser, cliAdapterId, model, effort}: EndpointProfile): string {
    return canonicalJson({endpointId, osUser, cliAdapterId, model, effort});
}

function registeredEndpoint(value: unknown): RegisteredEndpoint {
    const {account, planModel, ...profile} = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    const route = {batchId: 'x', ...profile};
    if (typeof account !== 'string' || typeof planModel !== 'string' || !isWorkerRoute(route) || 'batchId' in profile) throw invalid();
    const {endpointId, osUser, cliAdapterId, model, effort} = route;
    return {account, planModel, profile: {endpointId, osUser, cliAdapterId, model, effort}};
}

function invalid(): Error {
    return new Error(`${ENDPOINT_REGISTRY_PATH} does not match its closed contract.`);
}
