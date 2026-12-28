/**
 * Supplies `wt status` with the pack graph, effect history, and worker accounts
 * of one lane. It opens the activated index generation through the accepted
 * `IndexStore` and the journal through CA-10's reader, repairs nothing, and
 * reports anything it cannot verify as absent evidence rather than as a guess.
 */
import {userInfo} from 'node:os';
import {join} from 'node:path';
import type {EffectJournalRecord} from '../../../contracts/effects.js';
import {isWorkerRoute} from '../../../contracts/workerRoutes.js';
import {nodeEffectFileSystem, readEffectJournal} from '../../effect/index.js';
import {IndexStore, type IndexIdentity} from '../../index/index.js';
import {PACK_INDEX_COMPILER_VERSION, PACK_INDEX_DATABASE_SCHEMA_VERSION, isUuid} from '../../pack/index.js';
import {buildLaneFilePath} from '../../paths/index.js';
import {ContainedLaneReadFileStore, type LaneReadFileStore} from '../../read/index.js';
import {isJsonObject} from '../../schemaComposition/index.js';
import {hasDuplicateJsonObjectKey} from '../../schemaComposition/jsonDuplicateKeyDetector.js';
import type {StatusBatchEvidence, StatusBatchEvidenceSource, StatusBatchGraph} from '../../status/index.js';

const INDEX_ROOT = join('coordinator', 'index', 'pack');
const WORKER_ROUTES = join('coordinator', 'worker-routes.json');
const MAX_POINTER_BYTES = 4096;
const MAX_ROUTES_BYTES = 256 * 1024;

type Lane = Parameters<StatusBatchEvidenceSource['read']>[0];

export interface LaneBatchEvidenceReaderOptions {
    readonly files?: LaneReadFileStore;
    readonly observer?: () => string;
}

export class LaneBatchEvidenceReader implements StatusBatchEvidenceSource {
    private readonly files: LaneReadFileStore;
    private readonly observer: () => string;

    constructor(options: LaneBatchEvidenceReaderOptions = {}) {
        this.files = options.files ?? new ContainedLaneReadFileStore();
        this.observer = options.observer ?? (() => userInfo().username);
    }

    async read(lane: Lane): Promise<StatusBatchEvidence> {
        return {
            graph: await this.readGraph(lane).catch(() => null), effects: readEffects(lane.laneDir),
            osUsers: this.readAccounts(lane.laneDir), observer: this.observer()
        };
    }

    private async readGraph(lane: Lane): Promise<StatusBatchGraph | null> {
        const pointer = this.readDocument(lane.laneDir, join(INDEX_ROOT, 'current.json'), MAX_POINTER_BYTES);
        if (pointer === null || typeof pointer.indexId !== 'string' || !isUuid(pointer.indexId)) return null;
        const store = await IndexStore.openIndex(buildLaneFilePath(lane.laneDir, join(INDEX_ROOT, pointer.indexId)));
        try {
            if (!pointerNames(pointer, store.identity, lane.laneId)) return null;
            const tables = await store.indexTables();
            return {
                batchIndex: [...tables.batchesById.values()],
                dependencies: [...tables.dependsOnByBatch].flatMap(([batchId, targets]) =>
                    targets.map(dependsOnBatchId => ({batchId, dependsOnBatchId}))),
                repositoryClaims: [...tables.repositoryClaimsByBatch.values()].flat()
            };
        } finally {
            await store.close();
        }
    }

    /** An unusable routes document only costs the account hint; dispatch owns refusing it. */
    private readAccounts(laneDir: string): ReadonlyMap<string, string> {
        try {
            const routes = this.readDocument(laneDir, WORKER_ROUTES, MAX_ROUTES_BYTES)?.routes;
            return new Map((Array.isArray(routes) ? routes : []).filter(isWorkerRoute)
                .map(({batchId, osUser}) => [batchId, osUser]));
        } catch {
            return new Map();
        }
    }

    private readDocument(laneDir: string, path: string, maxBytes: number): Record<string, unknown> | null {
        const text = this.files.readOptional(laneDir, path, maxBytes);
        if (text === undefined || hasDuplicateJsonObjectKey(text)) return null;
        const value: unknown = JSON.parse(text);
        return isJsonObject(value) ? value : null;
    }
}

function readEffects(laneDir: string): readonly EffectJournalRecord[] | null {
    try {
        return readEffectJournal(laneDir, nodeEffectFileSystem).records;
    } catch {
        return null;
    }
}

/** The pointer selected the generation, so every other identity it declares must agree with it. */
function pointerNames(pointer: Record<string, unknown>, identity: IndexIdentity, laneId: string): boolean {
    return pointer.databaseSchemaVersion === PACK_INDEX_DATABASE_SCHEMA_VERSION
        && pointer.compilerVersion === PACK_INDEX_COMPILER_VERSION
        && identity.compilerVersion === pointer.compilerVersion && identity.laneId === laneId
        && identity.packSealId === pointer.packSealId && identity.manifestDigest === pointer.manifestDigest;
}
