/**
 * Brings the routes and the dispatch capsule of one batch into the lane, or, for a
 * dry run, says what it would bring. Every write goes through
 * `WatchDispatchAuthorizer`, under the lane lock and after its full judgement.
 */
import type {LaneAdvanceConfig} from '../../../parsing/index.js';
import type {WatchDispatchAuthorizer} from '../authorize/WatchDispatchAuthorizer.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';
import {readDispatchPolicy, type DispatchPolicy} from './dispatchPolicy.js';
import type {AdvanceAuthorization, AdvancePause, AdvanceRoutes} from './laneAdvanceContracts.js';
import {pauseRefusal} from './launchHold.js';
import {requireUniqueCandidate, type ReadySetReader} from '../WatchReadySetProjection.js';
import {planBatchRoutes} from './routePlan/batchRoutes.js';

export interface AdvancePreparationOptions {
    readonly laneDir: string;
    readonly packRepositoryRoot: () => string;
    readonly authorizer: () => Promise<WatchDispatchAuthorizer>;
    readonly drift: (batchId: string) => Promise<string | null>;
    readonly pause: () => AdvancePause | null;
    /** Read again under the lane lock, where its answer binds. */
    readonly config: () => LaneAdvanceConfig;
    readonly readySet: {open(): Promise<ReadySetReader>};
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

    async prepare(batchId: string, config: LaneAdvanceConfig): Promise<PreparedBatch> {
        const {laneDir, apply} = this.options;
        const authorizer = await this.options.authorizer();
        const ready = await this.options.readySet.open();
        const planned = config.routes ? planBatchRoutes(laneDir, batchId) : null;
        const routes = planned?.origins ?? null;
        const standing = authorizer.standingAuthorization(batchId);
        // Everything a write rests on, asked again under the lane lock.
        const guard = () => {
            this.requireUnchanged(config);
            requireUniqueCandidate(batchId, ready);
            if (authorizer.standingAuthorization(batchId) !== standing) throw changed('The authorization of the batch changed meanwhile.');
        };
        // Planned again there too, so an operator's edit in between is merged and not lost.
        const source = () => {
            guard();
            return planBatchRoutes(laneDir, batchId).prepared;
        };
        if (!config.authorize || standing !== null) {
            if (planned !== null) authorizer.mergeRoutes(source, apply);
            return {routes, authorization: {status: standing === null ? 'not-managed' : 'kept', proposalId: standing, replacedProposalId: null}};
        }
        const policy = this.policy();
        const {endpoints, acceptance, expiresInHours, manualBatchIds} = policy;
        if (manualBatchIds.includes(batchId)) {
            throw new WatchDispatchRefusal('ADVANCE_BATCH_MANUAL', `The dispatch policy reserves ${batchId} for an operator's own authorization.`);
        }
        const {proposalId, replacedProposalId} = await authorizer.authorize({
            batchId, endpoints, acceptance, expiresInHours, apply, guard: () => { guard(); this.requireStanding(policy); }, ...planned === null ? {} : {routes: source}
        });
        return {routes, authorization: {status: apply ? 'written' : 'would-write', proposalId, replacedProposalId}};
    }

    /** A pause or a setting turned off while the evidence was read must stop the write, not only the launch. */
    private requireUnchanged(judged: LaneAdvanceConfig): void {
        const refusal = pauseRefusal(this.options.pause);
        if (refusal !== null) throw refusal;
        const {enabled, authorize, routes, packDrift} = this.options.config();
        if (enabled === judged.enabled && authorize === judged.authorize && routes === judged.routes && packDrift === judged.packDrift) return;
        throw changed('A WATCH_LANE_AUTO_* setting changed while the batch was being prepared.');
    }

    private requireStanding(judged: DispatchPolicy): void {
        if (JSON.stringify(this.policy()) !== JSON.stringify(judged)) {
            throw new WatchDispatchRefusal('ADVANCE_POLICY_CHANGED', 'The dispatch policy changed while the batch was being authorized; the next pass uses the new one.');
        }
    }

    private policy(): DispatchPolicy {
        return readDispatchPolicy(this.options.laneDir, this.options.packRepositoryRoot());
    }
}

/** The next pass decides again from what holds then. */
function changed(message: string): WatchDispatchRefusal {
    return new WatchDispatchRefusal('ADVANCE_STATE_CHANGED', message);
}
