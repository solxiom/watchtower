import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {WatchtowerError} from '../../../contracts/errors.js';
import {WORKER_EVENT_JOURNAL_PATH, type WorkerEventRecord} from '../../../contracts/events.js';
import type {JsonObject, WorkerEventV1} from '../../../contracts/types.js';
import {RelevantLaneDiscovery, selectLane, type RelevantLaneQuery, type LaneSelectionContext} from '../../discovery/index.js';
import {nodeEffectFileSystem} from '../../effect/index.js';
import {readWorkerEventJournal} from '../../gitAcceptance/index.js';
import {ContainedLaneReadFileStore} from '../../read/index.js';
import {canonicalJson, isJsonObject, isRfc3339DateTime} from '../../schemaComposition/index.js';
import {hasDuplicateJsonObjectKey} from '../../schemaComposition/jsonDuplicateKeyDetector.js';
import {assertWorkerEventCompatibility, parseWorkerEventInput, workerEventError} from './workerEventInput.js';
import {appendWorkerJournalLine, withWorkerJournalLock} from './workerEventPersistence.js';

const MAX_BYTES = 8 * 1024 * 1024;

export class WorkerEventWriter {
    constructor(private readonly discovery = new RelevantLaneDiscovery(),
        private readonly clock = () => new Date(), private readonly ids: () => string = randomUUID) {}

    async append(query: RelevantLaneQuery & LaneSelectionContext, input: unknown): Promise<JsonObject> {
        const event = parseWorkerEventInput(input);
        const lane = selectLane(this.discovery.discover(query).lanes, query);
        try {
            return await withWorkerJournalLock(lane.laneDir, () => {
                const history = readHistory(lane.laneDir, lane.laneId);
                const eventId = this.ids();
                const record: WorkerEventV1 = {
                    schemaVersion: 1, eventId, sequence: history.ids.size, type: event.type, at: this.clock().toISOString(),
                    laneId: lane.laneId, policyVersion: policyVersion(lane.laneDir),
                    producer: 'coordinator-worker-event', correlationId: eventId, causationId: null, payload: event.payload
                };
                assertWorkerEventCompatibility(record);
                const data = {...record, payload: {...record.payload}};
                const line = canonicalJson(data);
                if (!validEnvelope(record) || history.ids.has(eventId) || history.bytes + Buffer.byteLength(line) + 1 > MAX_BYTES) corrupt();
                appendWorkerJournalLine(lane.laneDir, line);
                return data;
            });
        } catch (error) {
            if (error instanceof WatchtowerError) throw error;
            throw workerEventError('ERR_INTEGRITY_FAILURE', 'Check the lane policy, journal and state file access before retrying.');
        }
    }
}

function readHistory(laneDir: string, laneId: string): {ids: Set<string>; bytes: number} {
    const read = nodeEffectFileSystem.readText(join(laneDir, WORKER_EVENT_JOURNAL_PATH), MAX_BYTES);
    if (read.kind === 'missing') return {ids: new Set(), bytes: 0};
    if (read.kind !== 'text' || (read.text !== '' && !read.text.endsWith('\n'))) corrupt();
    if (read.text.split('\n').some(line => line !== '' && hasDuplicateJsonObjectKey(line))) corrupt();
    const records = readWorkerEventJournal(laneDir, nodeEffectFileSystem);
    const ids = new Set<string>();
    for (const [index, record] of records.entries()) {
        if (record.sequence !== index || record.laneId !== laneId || ids.has(record.eventId) || !validEnvelope(record)) corrupt();
        if (typeof record.payload.commits === 'string') corrupt();
        try { parseWorkerEventInput({...record.payload, type: record.type}); } catch { corrupt(); }
        ids.add(record.eventId);
    }
    if (records.length !== (read.text === '' ? 0 : read.text.split('\n').length - 1)) corrupt();
    return {ids, bytes: Buffer.byteLength(read.text)};
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function validEnvelope(record: WorkerEventRecord): boolean {
    return typeof record.eventId === 'string' && ID.test(record.eventId)
        && typeof record.correlationId === 'string' && ID.test(record.correlationId)
        && (record.causationId === null || typeof record.causationId === 'string' && ID.test(record.causationId))
        && typeof record.at === 'string' && isRfc3339DateTime(record.at)
        && typeof record.producer === 'string' && record.producer.length > 0
        && typeof record.policyVersion === 'string' && record.policyVersion.length > 0;
}

function policyVersion(laneDir: string): string {
    const text = new ContainedLaneReadFileStore().readRequired(laneDir, 'coordinator/routing-policy.json', 256 * 1024);
    if (hasDuplicateJsonObjectKey(text)) corrupt();
    const value: unknown = JSON.parse(text);
    if (!isJsonObject(value) || typeof value.policyVersion !== 'string' || value.policyVersion.length === 0) corrupt();
    return value.policyVersion;
}

function corrupt(): never {
    throw workerEventError('ERR_INTEGRITY_FAILURE', 'The journal or routing policy is corrupt; verify it before retrying.');
}
