/**
 * The operator's standing answer to what `wt coordinator dispatch authorize` asks
 * each time (`coordinator/lane.dispatch-policy.json`). It names the committed
 * reviewer records and the endpoints; it contains no verdict and no launch profile.
 */
import {isAbsolute, join, normalize} from 'node:path';
import {hasDuplicateJsonObjectKey} from '../../../schemaComposition/jsonDuplicateKeyDetector.js';
import {MAX_EXPIRY_HOURS, type AcceptancePaths, type AttestedEndpoint} from '../authorize/dispatchAuthorizationContracts.js';
import {readOwnedLaneFile} from '../dispatch/ownedLaneFile.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';

export const DISPATCH_POLICY_PATH = 'coordinator/lane.dispatch-policy.json';
const KEYS = ['endpoints', 'expiresInHours', 'indexAcceptancePath', 'manualBatchIds', 'projectionAcceptancePath', 'schemaVersion'];
const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const DEFAULT_EXPIRY_HOURS = 24;

export interface DispatchPolicy {
    readonly acceptance: AcceptancePaths;
    readonly endpoints: readonly AttestedEndpoint[];
    readonly expiresInHours: number;
    /** Batches only a person may authorize. */
    readonly manualBatchIds: readonly string[];
}

/** Acceptance paths are relative to the repository that holds the pack. */
export function readDispatchPolicy(laneDir: string, packRepositoryRoot: string): DispatchPolicy {
    let text: string | null;
    try {
        text = readOwnedLaneFile(laneDir, DISPATCH_POLICY_PATH);
    } catch (error) {
        throw invalid(error instanceof Error ? error.message : 'the file could not be read');
    }
    if (text === null) throw new WatchDispatchRefusal('ADVANCE_POLICY_MISSING', `The lane has no ${DISPATCH_POLICY_PATH}.`);
    const value = parse(text);
    const {schemaVersion, indexAcceptancePath, projectionAcceptancePath, endpoints, expiresInHours = DEFAULT_EXPIRY_HOURS, manualBatchIds = []} = value;
    if (schemaVersion !== 1 || Object.keys(value).some((key) => !KEYS.includes(key))) throw invalid('it has an unknown member or schemaVersion');
    if (!isRelative(indexAcceptancePath) || !isRelative(projectionAcceptancePath)) throw invalid('an acceptance path is not a relative path inside the repository');
    if (typeof expiresInHours !== 'number' || !Number.isInteger(expiresInHours) || expiresInHours < 1 || expiresInHours > MAX_EXPIRY_HOURS) {
        throw invalid(`expiresInHours is not an integer from 1 to ${MAX_EXPIRY_HOURS}`);
    }
    if (!isIdentityList(manualBatchIds)) throw invalid('manualBatchIds is not a list of batch identifiers');
    return {
        endpoints: attested(endpoints), expiresInHours, manualBatchIds,
        acceptance: {index: join(packRepositoryRoot, indexAcceptancePath), projection: join(packRepositoryRoot, projectionAcceptancePath)}
    };
}

function parse(text: string): Record<string, unknown> {
    let value: unknown = null;
    try { value = JSON.parse(text); } catch { value = null; }
    if (typeof value !== 'object' || value === null || Array.isArray(value) || hasDuplicateJsonObjectKey(text)) throw invalid('it is not one JSON object');
    return value as Record<string, unknown>;
}

function attested(value: unknown): readonly AttestedEndpoint[] {
    if (!Array.isArray(value)) throw invalid('endpoints is not a list');
    if (value.length === 0) throw new WatchDispatchRefusal('ADVANCE_POLICY_INCOMPLETE', `${DISPATCH_POLICY_PATH} admits no endpoint yet.`);
    const endpoints = value.map((entry: unknown) => {
        const {endpointId, capacityPoolId, ...rest} = typeof entry === 'object' && entry !== null ? entry as Record<string, unknown> : {};
        if (!isIdentity(endpointId) || !isIdentity(capacityPoolId) || Object.keys(rest).length > 0) throw invalid('an endpoint is not {endpointId, capacityPoolId}');
        return {endpointId, capacityPoolId};
    });
    if (new Set(endpoints.map(({endpointId}) => endpointId)).size !== endpoints.length) throw invalid('an endpoint is listed twice');
    return endpoints;
}

function isRelative(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && !isAbsolute(value) && !normalize(value).startsWith('..');
}

function isIdentity(value: unknown): value is string {
    return typeof value === 'string' && IDENTITY.test(value);
}

function isIdentityList(value: unknown): value is readonly string[] {
    return Array.isArray(value) && value.every(isIdentity);
}

function invalid(problem: string): WatchDispatchRefusal {
    return new WatchDispatchRefusal('ADVANCE_POLICY_INVALID', `${DISPATCH_POLICY_PATH}: ${problem}.`);
}
