import {createWatchtowerError, type ErrorCode} from '../../../contracts/errors.js';
import {roleEventCompatibility, validateEventCompatibility} from '../../../contracts/events.js';
import type {WorkerEventPayloadV1, WorkerEventType, WorkerEventV1} from '../../../contracts/types.js';
import {hasDuplicateJsonObjectKey} from '../../schemaComposition/jsonDuplicateKeyDetector.js';
import {isJsonObject} from '../../schemaComposition/index.js';

export interface WorkerEventInput {
    readonly type: WorkerEventType;
    readonly payload: WorkerEventPayloadV1;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

export function workerEventError(code: ErrorCode, remediation: string) {
    return createWatchtowerError(code, {operation: 'append worker event', target: 'state/worker-events.jsonl', remediation});
}

export function parseWorkerEventInput(value: unknown): WorkerEventInput {
    if (!isJsonObject(value) || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).some(key => !['type', 'role', 'batch', 'session', 'commits'].includes(key))) invalid();
    const {type, role, batch, session, commits} = value;
    if (role !== 'implementer' && role !== 'reviewer') invalid();
    if (type !== 'handoff' && type !== 'blocked' && type !== 'accept' && type !== 'reject') invalid();
    if (typeof batch !== 'string' || !ID.test(batch) || typeof session !== 'string' || !ID.test(session)) invalid();
    if (!roleEventCompatibility[role].includes(type)) invalid();
    const payload: WorkerEventPayloadV1 = {role, batch, session};
    if (commits !== undefined) {
        const map = typeof commits === 'string' ? decodeCommits(commits) : commits;
        if (type !== 'accept' || !isJsonObject(map) || Object.getPrototypeOf(map) !== Object.prototype) invalid();
        const entries: [string, string][] = [];
        for (const [key, hash] of Object.entries(map)) {
            if (!ID.test(key) || typeof hash !== 'string' || !COMMIT.test(hash)) invalid();
            entries.push([key, hash]);
        }
        payload.commits = Object.fromEntries(entries);
    }
    return {type, payload};
}

export function assertWorkerEventCompatibility(record: WorkerEventV1): void {
    if (validateEventCompatibility(record).length > 0) invalid();
}

function invalid(): never {
    throw workerEventError('ERR_INVALID_ARGUMENT', 'Supply a compatible worker role/type, batch and session; commits may contain full Git hashes only for accept.');
}

function decodeCommits(text: string): unknown {
    try {
        if (hasDuplicateJsonObjectKey(text)) invalid();
        return JSON.parse(text);
    } catch { invalid(); }
}
