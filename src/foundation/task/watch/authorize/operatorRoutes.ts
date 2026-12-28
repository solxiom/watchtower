/** Reads the operator's worker-routes document and normalizes its bytes for the lane. */
import {nodeEffectFileSystem} from '../../../effect/index.js';
import type {WorkerRoute} from '../../../../contracts/workerRoutes.js';
import {formattedCanonicalJson} from '../../../schemaComposition/index.js';
import {parseWorkerRoutes} from '../dispatch/watchDispatchAuthority.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';

const MAX_ROUTES_BYTES = 256 * 1024;

export interface OperatorRoutes {
    readonly routes: readonly WorkerRoute[];
    /** Canonical bytes, so re-applying the same routes changes nothing. */
    readonly text: string;
}

export function readOperatorRoutes(path: string): OperatorRoutes {
    const read = nodeEffectFileSystem.readText(path, MAX_ROUTES_BYTES);
    if (read.kind !== 'text') throw invalid(`${path} is ${read.kind === 'missing' ? 'missing' : `unreadable (${read.reason})`}.`);
    return parseOperatorRoutes(read.text);
}

/** The watcher's grammar, plus the whole-document rule that no batch is routed twice. */
export function parseOperatorRoutes(text: string): OperatorRoutes {
    let routes: readonly WorkerRoute[];
    try {
        routes = parseWorkerRoutes(text);
    } catch (error) {
        throw invalid(error instanceof Error ? error.message : 'The routes document could not be read.');
    }
    const repeated = routes.find(({batchId}, index) => routes.findIndex((route) => route.batchId === batchId) !== index);
    if (repeated !== undefined) throw invalid(`The routes document routes ${repeated.batchId} more than once.`);
    return {routes, text: formattedCanonicalJson({schemaVersion: 1, routes: routes.map((route) => ({...route}))})};
}

function invalid(message: string): WatchDispatchRefusal {
    return new WatchDispatchRefusal('WATCH_DISPATCH_ROUTE_INVALID', message);
}
