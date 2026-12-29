import {isWorkerRoute, type WorkerRoute} from '../../../../contracts/workerRoutes.js';
import {hasDuplicateJsonObjectKey} from '../../../schemaComposition/jsonDuplicateKeyDetector.js';
import {readOwnedLaneFile} from '../dispatch/ownedLaneFile.js';

export const REVIEWER_ROUTES_PATH = 'coordinator/reviewer-routes.json';
export const AUTO_REVIEW_PATH = 'coordinator/watch-auto-review.json';

export function readReviewerRoute(laneDir: string, batchId: string): WorkerRoute | null {
    const text = readOwnedLaneFile(laneDir, REVIEWER_ROUTES_PATH);
    if (text === null) return null;
    const routes = parseReviewerRoutes(text);
    const matches = routes.filter((route) => route.batchId === batchId);
    if (matches.length !== 1) return null;
    return matches[0];
}

export function parseReviewerRoutes(text: string): readonly WorkerRoute[] {
    if (hasDuplicateJsonObjectKey(text)) throw new Error(`${REVIEWER_ROUTES_PATH} repeats an object member.`);
    const value: unknown = JSON.parse(text);
    const document = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    if (Object.keys(document).length !== 2 || document.schemaVersion !== 1
        || !Array.isArray(document.routes) || !document.routes.every(isWorkerRoute)) {
        throw new Error(`${REVIEWER_ROUTES_PATH} does not match the closed worker-route contract.`);
    }
    return document.routes;
}

export function readAutoReviewEnabled(laneDir: string): boolean {
    const text = readOwnedLaneFile(laneDir, AUTO_REVIEW_PATH);
    if (text === null) return readOwnedLaneFile(laneDir, REVIEWER_ROUTES_PATH) !== null;
    const value: unknown = JSON.parse(text);
    const record = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
    return record.schemaVersion === 1 && record.enabled === true;
}