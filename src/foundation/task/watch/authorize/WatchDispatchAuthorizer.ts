/**
 * Prepares the authority `wt watch` spends: the dispatch capsule for one batch
 * and the worker routes (`docs/spec/coordinator-automation.md` §14.1).
 *
 * It runs only for an operator's command, never for the watcher. It launches
 * nothing and journals nothing. A candidate must pass the watcher's own parser,
 * authority check, and judgement before a byte is written, and the lane lock is
 * held while the lane is judged again and the files are replaced, so a dispatch
 * in progress never sees its capsule change.
 */
import type {LaneRuntimeContext} from '../../../../contracts/taskRuntime.js';
import type {WorkerRoute} from '../../../../contracts/workerRoutes.js';
import type {EffectClock} from '../../../effect/index.js';
import {parseAuthorizationCapsule} from '../../../index/assembly/IndexBuildAuthorizationSource.js';
import type {ValidationContext} from '../../../proposal/index.js';
import {
    WATCH_DISPATCH_CAPSULE_PATH, WORKER_ROUTES_PATH, readDispatchCapsule, readWorkerRoute, requireAdmittedEndpoint, requireDispatchAuthority
} from '../dispatch/watchDispatchAuthority.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';
import {judgeDispatch, requireValid} from '../dispatch/watchDispatchJudgement.js';
import type {DispatchPack} from '../dispatch/watchDispatchPack.js';
import {readDispatchPhase} from '../dispatch/watchDispatchState.js';
import {readAcceptanceSubjects, type SubjectLane} from './acceptanceSubjects.js';
import {composeCapsule, type CapsuleInput} from './dispatchCapsule.js';
import type {
    AcceptanceSubjects, AuthorityFileOutcome, DispatchAuthorizeRequest, DispatchRoutesRequest, RemainingGate
} from './dispatchAuthorizationContracts.js';
import {publishAuthority} from './authorityPublication.js';
import {readInstalledCapsule, reusableCapsule} from './installedCapsule.js';
import {bindPredecessors, readReviewerRecords, type ReviewerRecords} from './reviewerAcceptance.js';
import {readOperatorRoutes, type OperatorRoutes} from './operatorRoutes.js';

export interface WatchDispatchAuthorizerOptions {
    readonly context: LaneRuntimeContext;
    readonly indexId: string;
    readonly pack: DispatchPack;
    readonly policyVersion: () => string;
    readonly checkouts: () => ReadonlyMap<string, string>;
    /** Gates the capsule does not decide; they are reported and never block the write. */
    readonly remainingGates: (batchId: string, route: WorkerRoute | null) => Promise<readonly RemainingGate[]>;
    readonly clock: EffectClock;
}

export interface DispatchAuthorization {
    readonly proposalId: string;
    readonly expiresAt: string;
    readonly capsule: string;
    readonly routes: string | null;
    readonly replacedProposalId: string | null;
    readonly remainingGates: readonly RemainingGate[];
    readonly files: readonly AuthorityFileOutcome[];
}

interface Plan {
    readonly proposalId: string;
    readonly expiresAt: string;
    readonly capsule: string;
    readonly replacedProposalId: string | null;
    readonly route: WorkerRoute | null;
}

export class WatchDispatchAuthorizer {
    private readonly lane: SubjectLane;

    constructor(private readonly options: WatchDispatchAuthorizerOptions) {
        const {context: {laneDir, laneId}, indexId, pack} = options;
        this.lane = {laneDir, laneId, indexId, pack};
    }

    subjects(): AcceptanceSubjects {
        return readAcceptanceSubjects(this.lane);
    }

    async authorize(request: DispatchAuthorizeRequest): Promise<DispatchAuthorization> {
        const {batchId, routesPath} = request;
        const {laneDir} = this.lane;
        if (!this.lane.pack.batches.has(batchId)) {
            throw new WatchDispatchRefusal('DISPATCH_AUTHORIZE_BATCH_UNKNOWN', `The accepted pack has no batch ${batchId}.`);
        }
        this.requireUndispatched(batchId);
        const records = await readReviewerRecords(request.acceptance, this.options.checkouts());
        const routes = routesPath === undefined ? null : readOperatorRoutes(routesPath);
        const preview = this.plan(request, records, routes);
        const remainingGates = await this.options.remainingGates(batchId, preview.route);
        const written = (plan: Plan) => [
            ...(routes === null ? [] : [{path: WORKER_ROUTES_PATH, content: routes.text}]),
            // Last, because the capsule is what makes the routes spendable.
            {path: WATCH_DISPATCH_CAPSULE_PATH, content: plan.capsule}
        ];
        const {plan, files} = publishAuthority(laneDir, request.apply, preview, () => this.plan(request, records, routes), written);
        return {
            proposalId: plan.proposalId, expiresAt: plan.expiresAt, capsule: plan.capsule, routes: routes?.text ?? null,
            replacedProposalId: plan.replacedProposalId, remainingGates, files
        };
    }

    /** Installs routes alone. A capsule already on the lane must admit every one of them. */
    installRoutes({routesPath, apply}: DispatchRoutesRequest): {readonly routes: string; readonly files: readonly AuthorityFileOutcome[]} {
        const {laneDir} = this.lane;
        const routes = readOperatorRoutes(routesPath);
        const check = (): null => {
            const capsule = readDispatchCapsule(laneDir);
            if (capsule !== null) requireAllAdmitted(routes, capsule.currentState);
            return null;
        };
        const {files} = publishAuthority(laneDir, apply, check(), check, () => [{path: WORKER_ROUTES_PATH, content: routes.text}]);
        return {routes: routes.text, files};
    }

    /** Everything a write depends on, read synchronously so it can run again under the lane lock. */
    private plan(request: DispatchAuthorizeRequest, records: ReviewerRecords, routes: OperatorRoutes | null): Plan {
        const {batchId} = request;
        const {laneDir, laneId, pack} = this.lane;
        this.requireUndispatched(batchId);
        const input: CapsuleInput = {
            lane: this.lane, batchId, policyVersion: this.options.policyVersion(), endpoints: request.endpoints, records,
            predecessors: bindPredecessors(this.lane, this.subjects(), records), expiresInHours: request.expiresInHours
        };
        const now = this.options.clock.now();
        const installed = readInstalledCapsule(laneDir);
        const capsule = reusableCapsule(input, installed, now) ?? composeCapsule(input, now);
        const {proposal, state} = parseAuthorizationCapsule(capsule, WATCH_DISPATCH_CAPSULE_PATH);
        requireDispatchAuthority(proposal, state, laneId, batchId);
        requireValid(judgeDispatch(proposal, state, {laneDir, laneId, batchId, pack, now}).validation);
        if (routes !== null) requireAllAdmitted(routes, state);
        const {proposalId, expiresAt} = proposal;
        const replaced = installed?.proposalId ?? null;
        return {
            proposalId, expiresAt, capsule, replacedProposalId: replaced === proposalId ? null : replaced,
            route: this.admittedRoute(batchId, routes, state)
        };
    }

    /** The batch's route, or `null` when the lane has none yet: that is a gate still open, not a bad capsule. */
    private admittedRoute(batchId: string, routes: OperatorRoutes | null, state: ValidationContext): WorkerRoute | null {
        if (routes !== null) {
            const route = routes.routes.find((candidate) => candidate.batchId === batchId);
            if (route !== undefined) return route;
            throw new WatchDispatchRefusal('WATCH_DISPATCH_ROUTE_MISSING', `The routes document has no route for ${batchId}.`);
        }
        try {
            const route = readWorkerRoute(this.lane.laneDir, batchId);
            requireAdmittedEndpoint(route, state);
            return route;
        } catch (error) {
            if (error instanceof WatchDispatchRefusal && error.reason === 'WATCH_DISPATCH_ROUTE_MISSING') return null;
            throw error;
        }
    }

    /** A batch that was launched, or may have been, is never authorized again. */
    private requireUndispatched(batchId: string): void {
        const phase = readDispatchPhase(this.lane.laneDir, batchId);
        if (phase === 'dispatched') {
            throw new WatchDispatchRefusal('DISPATCH_AUTHORIZE_ALREADY_DISPATCHED', `${batchId} was already dispatched.`);
        }
        if (phase === 'in-doubt') {
            throw new WatchDispatchRefusal('WATCH_DISPATCH_UNRESOLVED',
                `An earlier dispatch of ${batchId} has no proven outcome; resolve it before authorizing another.`);
        }
    }
}

function requireAllAdmitted({routes}: OperatorRoutes, state: ValidationContext): void {
    for (const route of routes) requireAdmittedEndpoint(route, state);
}
