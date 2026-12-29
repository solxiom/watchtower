/**
 * Brings the routes and the dispatch capsule of one batch into the lane, or, for a
 * dry run, says what it would bring. Every write goes through
 * `WatchDispatchAuthorizer`, under the lane lock and after its full judgement.
 */
import type {LaneAdvanceConfig} from '../../../parsing/index.js';
import type {WatchDispatchAuthorizer} from '../authorize/WatchDispatchAuthorizer.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';
import {readDispatchPolicy, type DispatchPolicy} from './dispatchPolicy.js';
import type {AdvanceAuthorization, AdvanceRoutes} from './laneAdvanceContracts.js';
import {planBatchRoutes} from './routePlan/batchRoutes.js';

export interface AdvancePreparationOptions {
    readonly laneDir: string;
    readonly packRepositoryRoot: () => string;
    readonly authorizer: () => Promise<WatchDispatchAuthorizer>;
    readonly drift: (batchId: string) => Promise<string | null>;
    /** `false` writes nothing and reports what an advance would write. */
    readonly apply: boolean;
}

export interface PreparedBatch {
    readonly authorization: AdvanceAuthorization;
    readonly routes: AdvanceRoutes | null;
}

export class AdvancePreparation {
    constructor(private readonly options: AdvancePreparationOptions) {}

    async drift(batchId: string): Promise<string | null> {
        return await this.options.drift(batchId);
    }

    async prepare(batchId: string, config: Pick<LaneAdvanceConfig, 'authorize' | 'routes'>): Promise<PreparedBatch> {
        const {laneDir, apply} = this.options;
        const authorizer = await this.options.authorizer();
        const planned = config.routes ? planBatchRoutes(laneDir, batchId) : null;
        const routes = planned?.origins ?? null;
        // Planned again under the lane lock, so an operator's edit in between is merged and not lost.
        const source = () => planBatchRoutes(laneDir, batchId).prepared;
        const standing = authorizer.standingAuthorization(batchId);
        if (!config.authorize || standing !== null) {
            if (planned !== null) authorizer.mergeRoutes(source, apply);
            return {routes, authorization: {status: standing === null ? 'not-managed' : 'kept', proposalId: standing, replacedProposalId: null}};
        }
        const {endpoints, acceptance, expiresInHours, manualBatchIds} = this.policy();
        if (manualBatchIds.includes(batchId)) {
            throw new WatchDispatchRefusal('ADVANCE_BATCH_MANUAL', `The dispatch policy reserves ${batchId} for an operator's own authorization.`);
        }
        const {proposalId, replacedProposalId} = await authorizer.authorize({
            batchId, endpoints, acceptance, expiresInHours, apply, ...planned === null ? {} : {routes: source}
        });
        return {routes, authorization: {status: apply ? 'written' : 'would-write', proposalId, replacedProposalId}};
    }

    private policy(): DispatchPolicy {
        return readDispatchPolicy(this.options.laneDir, this.options.packRepositoryRoot());
    }
}
