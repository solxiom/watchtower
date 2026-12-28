/**
 * Preauthorized M0 dispatch of the one batch a unique ready set names
 * (`docs/spec/coordinator-automation.md` §14.1).
 *
 * It decides nothing and starts nothing. A durable capsule carries the
 * authorization, an operator route carries the launch profile,
 * `ProposalValidator` judges the capsule against live lane state, and
 * `EffectExecutor` owns the lane lock, the journal, and the one NVB task.
 * Every gate fails closed with a named reason, and a batch whose earlier
 * dispatch succeeded or is in doubt is never launched again.
 */
import type {EffectOutcome} from '../../../../contracts/effects.js';
import type {ProposalValidationResult} from '../../../../contracts/proposals.js';
import type {LaneRuntimeContext, LaneTaskRunResult} from '../../../../contracts/taskRuntime.js';
import type {JsonObject} from '../../../../contracts/types.js';
import type {WorkerRoute} from '../../../../contracts/workerRoutes.js';
import {
    EffectExecutor, nodeEffectFileSystem, type EffectClock, type EffectIdFactory, type EffectTaskRunner
} from '../../../effect/index.js';
import {ProposalValidator, validateProposalShape, type ValidationContext} from '../../../proposal/index.js';
import {canonicalJson} from '../../../schemaComposition/index.js';
import {verifiedAcceptedTargets} from '../watchJournalReaders.js';
import {readDispatchAuthorization, readWorkerRoute, type WatchDispatchAuthorization} from './watchDispatchAuthority.js';
import {WatchDispatchRefusal, dispatchReport, type WatchDispatchReport} from './watchDispatchContracts.js';
import {workerLaunchParameters, type PinnedDispatchRuntime} from './watchDispatchLaunch.js';
import {findDispatchDrift, type DispatchPack} from './watchDispatchPack.js';
import {overlayLiveState, readDispatchPhase} from './watchDispatchState.js';

/** Where the lane's pack and checkouts are now; resolved per dispatch. */
export interface DispatchLaneBindings {
    readonly tmuxPrefix: string;
    readonly packRepositoryRoot: string;
    readonly packPath: string;
    readonly packRoot: string;
    readonly checkouts: ReadonlyMap<string, string>;
}

export interface WatchDispatcherOptions {
    readonly pack: () => Promise<DispatchPack>;
    readonly bindings: () => DispatchLaneBindings;
    readonly runtime: PinnedDispatchRuntime;
    readonly runner: EffectTaskRunner;
    readonly clock: EffectClock;
    readonly ids: EffectIdFactory;
}

interface Admitted {
    readonly authorization: WatchDispatchAuthorization;
    readonly state: ValidationContext;
    readonly validation: ProposalValidationResult;
    readonly parameters: JsonObject;
}

export class WatchDispatcher {
    private readonly validator = new ProposalValidator();
    private pack: DispatchPack | null = null;

    constructor(private readonly options: WatchDispatcherOptions) {}

    async dispatch(batchId: string, context: LaneRuntimeContext): Promise<WatchDispatchReport> {
        const phase = readDispatchPhase(context.laneDir, batchId);
        if (phase === 'dispatched') return dispatchReport(batchId, 'already-dispatched', null, null);
        if (phase === 'in-doubt') {
            return dispatchReport(batchId, 'uncertain', 'WATCH_DISPATCH_UNRESOLVED',
                'An earlier dispatch has no proven outcome; resolve it from the effect journal and tmux before launching again.');
        }
        try {
            const pack = this.pack ??= await this.options.pack();
            return await this.apply(batchId, context, pack, await this.admit(batchId, context, pack));
        } catch (error) {
            if (!(error instanceof WatchDispatchRefusal)) throw error;
            return dispatchReport(batchId, 'refused', error.reason, error.message);
        }
    }

    /** Every refusal here precedes the lane lock and the first journal record. */
    private async admit(batchId: string, context: LaneRuntimeContext, pack: DispatchPack): Promise<Admitted> {
        const {laneDir, laneId} = context;
        const authorization = readDispatchAuthorization(laneDir, laneId, batchId);
        const route = readWorkerRoute(laneDir, batchId);
        requireAdmittedEndpoint(route, authorization.state);
        const bindings = this.options.bindings();
        const parameters = workerLaunchParameters({batchId, route, pack, ...bindings});
        if (!this.options.runtime.accepts(context, parameters)) {
            throw new WatchDispatchRefusal('WATCH_DISPATCH_RUNTIME_UNSUPPORTED',
                `The lane's pinned runtime ${context.runtimeVersion} does not accept this worker launch; 0.1.4 is the first that can.`);
        }
        const {state, validation} = this.judge(authorization.proposal, authorization.state, batchId, context, pack);
        if (!validation.valid) {
            const [first] = validation.errors;
            throw new WatchDispatchRefusal(first.code, `${first.subject}: ${first.message}`);
        }
        const drift = await findDispatchDrift({
            pack, batchId, acceptedBatchIds: verifiedAcceptedTargets(laneDir), ...bindings
        });
        if (drift !== null) throw new WatchDispatchRefusal('WATCH_DISPATCH_BASELINE_DRIFT', drift);
        return {authorization, state, validation, parameters};
    }

    private judge(
        proposal: unknown, capsule: ValidationContext, batchId: string, context: LaneRuntimeContext, pack: DispatchPack
    ): {readonly state: ValidationContext; readonly validation: ProposalValidationResult} {
        const state = overlayLiveState(capsule, {
            laneDir: context.laneDir, laneId: context.laneId, batchId, pack, now: this.options.clock.now()
        });
        return {state, validation: this.validator.validateProposal(proposal, state)};
    }

    private async apply(
        batchId: string, context: LaneRuntimeContext, pack: DispatchPack, admitted: Admitted
    ): Promise<WatchDispatchReport> {
        const {authorization, state, validation, parameters} = admitted;
        const {runtime, clock, ids} = this.options;
        const launch = observedRunner(this.options.runner);
        const executor = new EffectExecutor({
            files: nodeEffectFileSystem, clock, ids, runner: launch.runner,
            actions: runtime.actions(context), target: runtime.target(context)
        });
        const outcome = await executor.apply({
            laneDir: context.laneDir, cycleId: authorization.proposal.cycleId, proposal: authorization.proposal,
            validation, currentState: state, parameters, runtimeContext: context,
            revalidate: () => {
                const next = authorization.reread();
                const judged = this.judge(next.proposal, next.state, batchId, context, pack);
                return {state: judged.state, result: sameProposal(authorization, next.proposal) ? judged.validation : CHANGED};
            }
        });
        return settle(batchId, String(parameters.session), outcome, launch.warnings());
    }
}

const CHANGED: ProposalValidationResult = Object.freeze({
    valid: false, warnings: [],
    errors: [{code: 'PROPOSAL_EVIDENCE_DRIFT' as const, subject: 'proposal', message: 'the capsule changed while the dispatch was prepared'}]
});

function sameProposal(authorization: WatchDispatchAuthorization, next: unknown): boolean {
    return canonicalJson(JSON.parse(JSON.stringify(validateProposalShape(next))))
        === canonicalJson(JSON.parse(JSON.stringify(authorization.proposal)));
}

function requireAdmittedEndpoint(route: WorkerRoute, state: ValidationContext): void {
    if (state.routingPolicy.activeEndpointPool.includes(route.endpointId)
        && state.endpointState.some(({endpointId}) => endpointId === route.endpointId)) return;
    throw new WatchDispatchRefusal('WATCH_DISPATCH_ENDPOINT_NOT_ADMITTED',
        `The capsule does not admit endpoint ${route.endpointId} with reserved capacity.`);
}

/** The journal records that a launch did not apply; the task's own warnings say why. */
function observedRunner(runner: EffectTaskRunner): {readonly runner: EffectTaskRunner; readonly warnings: () => string} {
    let last: LaneTaskRunResult | null = null;
    return {
        runner: {run: async (invocation) => last = await runner.run(invocation)},
        warnings: () => {
            const result = last?.outcome === 'completed' ? last.result as {readonly warnings?: unknown} | null : null;
            return Array.isArray(result?.warnings) ? result.warnings.join('; ') : '';
        }
    };
}

function settle(batchId: string, session: string, outcome: EffectOutcome, warnings: string): WatchDispatchReport {
    switch (outcome.status) {
        case 'applied': return dispatchReport(batchId, 'dispatched', null, `tmux session ${session}`);
        case 'uncertain': return dispatchReport(batchId, 'uncertain', outcome.reason, outcome.message);
        case 'refused': return dispatchReport(batchId, 'refused', outcome.reason, [outcome.message, warnings].filter(Boolean).join(' '));
        case 'replayed':
            return outcome.recordedOutcome.payload.phase === 'verified'
                ? dispatchReport(batchId, 'already-dispatched', null, null)
                : dispatchReport(batchId, 'refused', 'WATCH_DISPATCH_PREVIOUS_ATTEMPT_FAILED',
                    'This proposal already failed to launch; a retry needs a capsule with a new proposal.');
    }
}
