/**
 * Prepares the authority `wt watch` spends: the dispatch capsule for one batch
 * and the worker routes (`docs/spec/coordinator-automation.md` §14.1).
 *
 * It runs for an operator's command, and for the watcher only where the lane's
 * operator turned auto-advance on. It launches nothing and journals nothing. A candidate must pass the watcher's own parser,
 * authority check, and judgement before a byte is written, and the lane lock is
 * held while the lane is judged again and the files are replaced, so a dispatch
 * in progress never sees its capsule change.
 */
import type {LaneRuntimeContext} from '../../../../contracts/taskRuntime.js';
import type {WorkerRoute} from '../../../../contracts/workerRoutes.js';
import type {EffectClock} from '../../../effect/index.js';
import {parseAuthorizationCapsule} from '../../../index/assembly/index.js';
import type {ValidationContext} from '../../../proposal/index.js';
import {readSpendableRoute, requireKnownProfile} from '../dispatch/endpointProfiles.js';
import {
    WATCH_DISPATCH_CAPSULE_PATH, WORKER_ROUTES_PATH, readDispatchAuthorization, readDispatchCapsule, requireAdmittedEndpoint,
    requireDispatchAuthority
} from '../dispatch/watchDispatchAuthority.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';
import {judgeDispatch, requireValid} from '../dispatch/watchDispatchJudgement.js';
import type {DispatchPack} from '../dispatch/watchDispatchPack.js';
import {readDispatchPhase} from '../dispatch/watchDispatchState.js';
import {readAcceptanceSubjects, type SubjectLane} from './acceptanceSubjects.js';
import {composeCapsule, type CapsuleInput} from './dispatchCapsule.js';
import type {
    AcceptanceSubjects, AuthorityFileOutcome, DispatchAuthorizeRequest, DispatchRoutesRequest, OperatorRoutes, PreparedRoutes, RemainingGate
} from './dispatchAuthorizationContracts.js';
import {publishAuthority} from './authorityPublication.js';
import {readInstalledCapsule, reusableCapsule} from './installedCapsule.js';
import {bindPredecessors, readReviewerRecords, type ReviewerRecords} from './reviewerAcceptance.js';
import {readOperatorRoutes, routeFiles} from './operatorRoutes.js';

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
    readonly routes: PreparedRoutes;
}

type RouteSource = () => PreparedRoutes;
const NO_ROUTES: PreparedRoutes = {worker: null, reviewer: null};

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
        const operator = routesPath === undefined ? NO_ROUTES : {worker: readOperatorRoutes(routesPath), reviewer: null};
        const routes = request.routes ?? (() => operator);
        const preview = this.plan(request, records, routes);
        const remainingGates = await this.options.remainingGates(batchId, preview.route);
        const written = (plan: Plan) => [
            ...routeFiles(plan.routes),
            // Last, because the capsule is what makes the routes spendable.
            {path: WATCH_DISPATCH_CAPSULE_PATH, content: plan.capsule}
        ];
        const {plan, files} = publishAuthority(laneDir, request.apply, preview, () => this.plan(request, records, routes), written);
        return {
            proposalId: plan.proposalId, expiresAt: plan.expiresAt, capsule: plan.capsule, routes: plan.routes.worker?.text ?? null,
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
            // A route that was already spent is history, whatever its endpoint means now.
            for (const route of routes.routes) if (readDispatchPhase(laneDir, route.batchId) !== 'dispatched') requireKnownProfile(laneDir, route);
            return null;
        };
        const {files} = publishAuthority(laneDir, apply, check(), check, () => [{path: WORKER_ROUTES_PATH, content: routes.text}]);
        return {routes: routes.text, files};
    }

    /** The proposal of an installed capsule that this lane could spend on the batch now, whoever wrote it. */
    standingAuthorization(batchId: string): string | null {
        const {laneDir, laneId, pack} = this.lane;
        try {
            const {proposal, state} = readDispatchAuthorization(laneDir, laneId, batchId);
            const {validation} = judgeDispatch(proposal, state, {laneDir, laneId, batchId, pack, now: this.options.clock.now()});
            return validation.valid ? proposal.proposalId : null;
        } catch (error) {
            if (error instanceof WatchDispatchRefusal) return null;
            throw error;
        }
    }

    /** Adds planned routes beside an authorization that stands. Its capsule must admit every worker route. */
    mergeRoutes(source: RouteSource, apply: boolean): readonly AuthorityFileOutcome[] {
        const {laneDir} = this.lane;
        const check = (): PreparedRoutes => {
            const routes = source();
            const capsule = routes.worker === null ? null : readDispatchCapsule(laneDir);
            if (routes.worker !== null && capsule !== null) requireAllAdmitted(routes.worker, capsule.currentState);
            return routes;
        };
        const preview = check();
        return routeFiles(preview).length === 0 ? [] : publishAuthority(laneDir, apply, preview, check, routeFiles).files;
    }

    /** Everything a write depends on, read synchronously so it can run again under the lane lock. */
    private plan(request: DispatchAuthorizeRequest, records: ReviewerRecords, source: RouteSource): Plan {
        const {batchId} = request;
        const {laneDir, laneId, pack} = this.lane;
        this.requireUndispatched(batchId);
        request.guard?.();
        const routes = source();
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
        if (routes.worker !== null) requireAllAdmitted(routes.worker, state);
        const {proposalId, expiresAt} = proposal;
        const replaced = installed?.proposalId ?? null;
        return {
            proposalId, expiresAt, capsule, replacedProposalId: replaced === proposalId ? null : replaced,
            route: this.admittedRoute(batchId, routes.worker, state), routes
        };
    }

    /** The batch's route, or `null` when the lane has none yet: that is a gate still open, not a bad capsule. */
    private admittedRoute(batchId: string, routes: OperatorRoutes | null, state: ValidationContext): WorkerRoute | null {
        if (routes !== null) {
            const route = routes.routes.find((candidate) => candidate.batchId === batchId);
            if (route === undefined) throw new WatchDispatchRefusal('WATCH_DISPATCH_ROUTE_MISSING', `The routes document has no route for ${batchId}.`);
            requireKnownProfile(this.lane.laneDir, route);
            return route;
        }
        try {
            return readSpendableRoute(this.lane.laneDir, batchId, state);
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
