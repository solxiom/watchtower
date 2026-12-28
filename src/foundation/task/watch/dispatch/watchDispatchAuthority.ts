/**
 * The two operator-supplied inputs a watcher dispatch needs: the durable
 * authorization capsule and the batch's worker route.
 *
 * The watcher authors neither. The capsule goes through the accepted parser that
 * already defines what authorizes a lane mutation, and its proposal must name
 * this batch, this lane, and the M0 origin before anything else is considered.
 */
import type {CoordinatorAuthorization} from '../../../../contracts/coordinatorMutation.js';
import type {DecisionProposal} from '../../../../contracts/proposals.js';
import {isWorkerRoute, type WorkerRoute} from '../../../../contracts/workerRoutes.js';
import {DurableIndexBuildAuthorizationSource} from '../../../index/assembly/IndexBuildAuthorizationSource.js';
import {validateProposalShape, type ValidationContext} from '../../../proposal/index.js';
import {hasDuplicateJsonObjectKey} from '../../../schemaComposition/jsonDuplicateKeyDetector.js';
import {readOwnedLaneFile} from './ownedLaneFile.js';
import {WatchDispatchRefusal, type WatchDispatchReason} from './watchDispatchContracts.js';

export const WATCH_DISPATCH_CAPSULE_PATH = 'coordinator/authorizations/watch-dispatch.json';
export const WORKER_ROUTES_PATH = 'coordinator/worker-routes.json';

export interface WatchDispatchAuthorization {
    readonly proposal: DecisionProposal;
    readonly state: ValidationContext;
    /** Re-reads the capsule; used under the lane lock. */
    readonly reread: CoordinatorAuthorization['revalidate'];
}

export function readDispatchAuthorization(laneDir: string, laneId: string, batchId: string): WatchDispatchAuthorization {
    const authorization = readCapsule(laneDir);
    const proposal = validateProposalShape(authorization.proposal);
    const state = authorization.currentState;
    const {body} = proposal;
    if (body.type !== 'select-ready-batch' || body.batchId !== batchId) {
        throw mismatch(`The capsule does not authorize dispatching ${batchId}.`);
    }
    if (state.laneId !== laneId) throw mismatch('The capsule belongs to another lane.');
    if (state.origin !== 'M0-system' || state.decisionClass !== 'M0') {
        throw mismatch('The watcher may spend only a capsule with origin M0-system and class M0.');
    }
    if (proposal.requestedEffects.length !== 1) throw mismatch('The capsule must request exactly one dispatch-batch effect.');
    return {proposal, state, reread: () => authorization.revalidate()};
}

export function readWorkerRoute(laneDir: string, batchId: string): WorkerRoute {
    const text = guarded('WATCH_DISPATCH_ROUTE_INVALID', () => readOwnedLaneFile(laneDir, WORKER_ROUTES_PATH));
    if (text === null) throw missingRoute(batchId);
    const matches = guarded('WATCH_DISPATCH_ROUTE_INVALID', () => parseRoutes(text)).filter((route) => route.batchId === batchId);
    if (matches.length === 0) throw missingRoute(batchId);
    if (matches.length > 1) {
        throw new WatchDispatchRefusal('WATCH_DISPATCH_ROUTE_INVALID', `${WORKER_ROUTES_PATH} routes ${batchId} more than once.`);
    }
    return matches[0];
}

function readCapsule(laneDir: string): CoordinatorAuthorization {
    const text = guarded('WATCH_DISPATCH_AUTHORIZATION_INVALID', () => readOwnedLaneFile(laneDir, WATCH_DISPATCH_CAPSULE_PATH));
    if (text === null) {
        throw new WatchDispatchRefusal('WATCH_DISPATCH_AUTHORIZATION_MISSING',
            `The lane holds no ${WATCH_DISPATCH_CAPSULE_PATH}; the watcher may not author one.`);
    }
    return guarded('WATCH_DISPATCH_AUTHORIZATION_INVALID',
        () => new DurableIndexBuildAuthorizationSource(WATCH_DISPATCH_CAPSULE_PATH).read(laneDir));
}

function parseRoutes(text: string): readonly WorkerRoute[] {
    if (hasDuplicateJsonObjectKey(text)) throw new Error(`${WORKER_ROUTES_PATH} repeats an object member.`);
    const value: unknown = JSON.parse(text);
    const document = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    if (Object.keys(document).length !== 2 || document.schemaVersion !== 1
        || !Array.isArray(document.routes) || !document.routes.every(isWorkerRoute)) {
        throw new Error(`${WORKER_ROUTES_PATH} does not match the closed worker-route contract.`);
    }
    return document.routes;
}

function guarded<T>(reason: WatchDispatchReason, read: () => T): T {
    try {
        return read();
    } catch (error) {
        throw new WatchDispatchRefusal(reason, error instanceof Error ? error.message : String(error));
    }
}

function mismatch(message: string): WatchDispatchRefusal {
    return new WatchDispatchRefusal('WATCH_DISPATCH_AUTHORIZATION_MISMATCH', message);
}

function missingRoute(batchId: string): WatchDispatchRefusal {
    return new WatchDispatchRefusal('WATCH_DISPATCH_ROUTE_MISSING', `${WORKER_ROUTES_PATH} has no route for ${batchId}.`);
}
