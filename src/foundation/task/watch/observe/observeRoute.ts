/**
 * Reads the model a batch is routed to, tolerating what dispatch refuses.
 *
 * `readWorkerRoute` rejects the whole document when one entry is malformed. An
 * empty model is one of the mistakes worth naming, so this reader looks only at
 * the members it reports. It describes the file as it is now, which may differ
 * from what the running worker was launched with.
 */
import {isJsonObject} from '../../../schemaComposition/index.js';
import {readOwnedLaneFile} from '../dispatch/ownedLaneFile.js';
import {WORKER_ROUTES_PATH} from '../dispatch/watchDispatchAuthority.js';
import {boundedLine, type ObservedRoute} from './watchObserveContracts.js';

export type RouteEvidence =
    | {readonly state: 'routed'; readonly route: ObservedRoute}
    | {readonly state: 'missing'}
    | {readonly state: 'invalid'};

/** Template values a routing document ships with before an operator fills it in. */
const PLACEHOLDER_MODELS = new Set([
    '', 'configured-model', 'model', 'model-id', 'model-name', 'model-slug', 'your-model', 'placeholder',
    'change-me', 'changeme', 'replace-me', 'todo', 'tbd'
]);
const MAX_VALUE = 128;

export function isPlaceholderModel(model: string): boolean {
    const value = model.trim().toLowerCase();
    return PLACEHOLDER_MODELS.has(value) || /^<.*>$/u.test(value);
}

export function readRouteEvidence(laneDir: string, batchId: string): RouteEvidence {
    try {
        const text = readOwnedLaneFile(laneDir, WORKER_ROUTES_PATH);
        if (text === null) return {state: 'missing'};
        const document: unknown = JSON.parse(text);
        if (!isJsonObject(document) || !Array.isArray(document.routes)) return {state: 'invalid'};
        const matches = document.routes.filter(isJsonObject).filter((route) => route.batchId === batchId);
        if (matches.length === 0) return {state: 'missing'};
        const {model, effort} = matches[0];
        if (matches.length > 1 || (model !== undefined && typeof model !== 'string')) return {state: 'invalid'};
        return {state: 'routed', route: {
            model: boundedLine(model ?? '', MAX_VALUE),
            effort: typeof effort === 'string' ? boundedLine(effort, MAX_VALUE) : null
        }};
    } catch {
        return {state: 'invalid'};
    }
}
