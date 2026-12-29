/**
 * Finds the implementer and reviewer route of one batch and merges them into the
 * lane's route documents. It writes nothing.
 *
 * Order of authority: a route already installed, then the operator's
 * `coordinator/dispatch-routes.json`, then `model-plan.md`. An installed route is
 * never changed, and other batches keep theirs.
 */
import {isWorkerRoute, type WorkerRoute} from '../../../../../contracts/workerRoutes.js';
import {formattedCanonicalJson} from '../../../../schemaComposition/index.js';
import {hasDuplicateJsonObjectKey} from '../../../../schemaComposition/jsonDuplicateKeyDetector.js';
import type {PreparedRoutes} from '../../authorize/dispatchAuthorizationContracts.js';
import {parseOperatorRoutes} from '../../authorize/operatorRoutes.js';
import {readOwnedLaneFile} from '../../dispatch/ownedLaneFile.js';
import {WORKER_ROUTES_PATH, parseWorkerRoutes} from '../../dispatch/watchDispatchAuthority.js';
import {WatchDispatchRefusal} from '../../dispatch/watchDispatchContracts.js';
import {AUTO_REVIEW_PATH, REVIEWER_ROUTES_PATH, parseReviewerRoutes, readAutoReviewEnabled} from '../../review/readReviewerRoute.js';
import type {AdvanceRoutes, RouteOrigin} from '../laneAdvanceContracts.js';
import {readPlannedRow, unplanned, type PlanRole} from './modelPlanTable.js';
import {resolvePlannedRoute} from './plannedEndpoints.js';

export const DISPATCH_ROUTES_PATH = 'coordinator/dispatch-routes.json';
export const MODEL_PLAN_PATH = 'model-plan.md';

export interface BatchRoutes {
    readonly origins: AdvanceRoutes;
    readonly prepared: PreparedRoutes;
}

interface Found {
    readonly route: WorkerRoute;
    readonly origin: RouteOrigin;
}

export function planBatchRoutes(laneDir: string, batchId: string): BatchRoutes {
    try {
        const workers = installed(laneDir, WORKER_ROUTES_PATH, parseWorkerRoutes);
        const implementer = find(laneDir, batchId, 'implementer', workers, null);
        const reviewers = reviewsAutomatically(laneDir) ? installed(laneDir, REVIEWER_ROUTES_PATH, parseReviewerRoutes) : null;
        const reviewer = reviewers === null ? null : find(laneDir, batchId, 'reviewer', reviewers, implementer.route.osUser);
        return {
            origins: {implementer: implementer.origin, reviewer: reviewer?.origin ?? null},
            prepared: {
                worker: implementer.origin === 'installed' ? null : parseOperatorRoutes(documentOf([...workers, implementer.route])),
                reviewer: reviewers === null || reviewer === null || reviewer.origin === 'installed' ? null
                    : documentOf([...reviewers, reviewer.route])
            }
        };
    } catch (error) {
        if (error instanceof WatchDispatchRefusal) throw error;
        throw unplanned(error instanceof Error ? error.message : 'A route document could not be read.');
    }
}

function find(laneDir: string, batchId: string, role: PlanRole, routes: readonly WorkerRoute[], implementerUser: string | null): Found {
    const matches = routes.filter((route) => route.batchId === batchId);
    if (matches.length > 1) throw unplanned(`${batchId} has more than one installed ${role} route.`);
    const found: Found = matches.length === 1 ? {route: matches[0], origin: 'installed'}
        : operatorRoute(laneDir, batchId, role) ?? {route: plannedRoute(laneDir, batchId, role, implementerUser), origin: 'model-plan'};
    if (found.route.osUser === implementerUser) {
        throw unplanned(`The ${found.origin} reviewer route of ${batchId} runs as its implementer's account ${implementerUser}.`);
    }
    return found;
}

function plannedRoute(laneDir: string, batchId: string, role: PlanRole, implementerUser: string | null): WorkerRoute {
    const plan = readOwnedLaneFile(laneDir, MODEL_PLAN_PATH);
    if (plan === null) throw unplanned(`${batchId} has no ${role} route, and the lane has no ${MODEL_PLAN_PATH}.`);
    return resolvePlannedRoute(laneDir, batchId, readPlannedRow(plan, role, batchId), implementerUser);
}

function operatorRoute(laneDir: string, batchId: string, role: PlanRole): Found | null {
    const text = readOwnedLaneFile(laneDir, DISPATCH_ROUTES_PATH);
    if (text === null) return null;
    const value: unknown = hasDuplicateJsonObjectKey(text) ? null : JSON.parse(text);
    const {schemaVersion, implementers, reviewers, ...rest} = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    if (schemaVersion !== 1 || !isRouteList(implementers) || !isRouteList(reviewers) || Object.keys(rest).length > 0) {
        throw unplanned(`${DISPATCH_ROUTES_PATH} does not match its closed contract.`);
    }
    const matches = (role === 'implementer' ? implementers : reviewers).filter((route) => route.batchId === batchId);
    if (matches.length > 1) throw unplanned(`${DISPATCH_ROUTES_PATH} has more than one ${role} route for ${batchId}.`);
    return matches.length === 0 ? null : {route: matches[0], origin: 'dispatch-routes'};
}

/** Without the setting file, installing the first reviewer route is what turns automatic review on. */
function reviewsAutomatically(laneDir: string): boolean {
    return readOwnedLaneFile(laneDir, AUTO_REVIEW_PATH) === null || readAutoReviewEnabled(laneDir);
}

function installed(laneDir: string, path: string, parse: (text: string) => readonly WorkerRoute[]): readonly WorkerRoute[] {
    const text = readOwnedLaneFile(laneDir, path);
    return text === null ? [] : parse(text);
}

function documentOf(routes: readonly WorkerRoute[]): string {
    return formattedCanonicalJson({schemaVersion: 1, routes: routes.map((route) => ({...route}))});
}

function isRouteList(value: unknown): value is readonly WorkerRoute[] {
    return Array.isArray(value) && value.every(isWorkerRoute);
}
