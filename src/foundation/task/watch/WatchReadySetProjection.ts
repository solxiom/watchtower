/**
 * The watcher's log-only ready-set projection (`coordinator-automation.md` §5.3).
 *
 * `computeReadySet` stays the one algorithm. The watcher can prove the pending,
 * dependency, and acceptance inputs; it has no evidence for drift, claims,
 * endpoints, or capacity, so those gates are supplied as open and named in
 * `unevaluated`. For that reason the result is only reported: it is never
 * written to `coordinator/projections/ready-set.json`, where a reader would take
 * it for the complete projection.
 */
import {join} from 'node:path';
import type {ReadySetParams} from '../../../contracts/scheduling.js';
import {IndexStore} from '../../index/index.js';
import {buildLaneFilePath} from '../../paths/index.js';
import {computeReadySet} from '../../scheduling/index.js';
import {UNEVALUATED_READY_GATES, type WatchReadySummary} from './watchMechanicalContracts.js';
import {verifiedAcceptedTargets} from './watchJournalReaders.js';

type PackGraph = Pick<ReadySetParams, 'batchIndex' | 'dependencies' | 'repositoryClaims'>;

export interface WatchPackIdentity {
    readonly laneId: string;
    readonly laneDir: string;
    readonly indexId: string;
}

export class WatchReadySetProjection {
    /** One index generation is immutable, so its graph is read once per attachment. */
    private graph: PackGraph | null = null;

    constructor(private readonly pack: WatchPackIdentity) {}

    async project(): Promise<WatchReadySummary> {
        this.graph ??= await readPackGraph(this.pack);
        const classes = [...new Set(this.graph.batchIndex.map((batch) => batch.implementationReasoning))];
        const result = computeReadySet({
            ...this.graph, laneId: this.pack.laneId, acceptedBatchIds: verifiedAcceptedTargets(this.pack.laneDir),
            activeClaims: [], candidateBindings: [], activeBindings: [],
            endpointRoutes: classes.map((reasoningClass) => ({reasoningClass, active: true})),
            capacityReserved: classes.map((reasoningClass) => ({reasoningClass, available: true}))
        });
        return Object.freeze({
            classification: result.classification, pending: result.pendingBatchIds.length,
            candidateBatchIds: result.candidateBatchIds, unevaluated: UNEVALUATED_READY_GATES
        });
    }
}

/** Opens the preflight-pinned generation. Its verified tables outlive the closed handle. */
async function readPackGraph(pack: WatchPackIdentity): Promise<PackGraph> {
    const store = await IndexStore.openIndex(
        buildLaneFilePath(pack.laneDir, join('coordinator', 'index', 'pack', pack.indexId)));
    try {
        const tables = await store.indexTables();
        return {
            batchIndex: [...tables.batchesById.values()],
            dependencies: [...tables.dependsOnByBatch].flatMap(([batchId, targets]) =>
                targets.map((dependsOnBatchId) => ({batchId, dependsOnBatchId}))),
            repositoryClaims: [...tables.repositoryClaimsByBatch.values()].flat()
        };
    } finally {
        await store.close();
    }
}
