/**
 * Front of `wt coordinator dispatch`: resolves the lane through the watcher's own
 * preflight, composes the authorizer over it, and returns one typed result.
 *
 * Preflight proves the lane, its installed runtime, and the activated index, so
 * a capsule is only ever written for a generation the watcher would pin.
 */
import {WatchtowerError} from '../../../../contracts/index.js';
import type {LaneRuntimeContext} from '../../../../contracts/taskRuntime.js';
import type {JsonObject, JsonValue} from '../../../../contracts/types.js';
import type {WorkerRoute} from '../../../../contracts/workerRoutes.js';
import {ContainedLaneReadFileStore} from '../../../read/index.js';
import {RuntimeCatalog} from '../../../runtime/index.js';
import {verifiedAcceptedTargets} from '../watchJournalReaders.js';
import {WatchPreflight, type WatchPreflightQuery, type WatchPreflightResult} from '../WatchPreflight.js';
import {WatchReadySetProjection} from '../WatchReadySetProjection.js';
import {WatchDispatchRefusal} from '../dispatch/watchDispatchContracts.js';
import {lanePinnedDispatchRuntime, workerLaunchParameters} from '../dispatch/watchDispatchLaunch.js';
import {findDispatchDrift, loadDispatchPack, type DispatchPack} from '../dispatch/watchDispatchPack.js';
import {laneBindings, runtimeContext, type DispatchLaneBindings} from '../dispatch/watchLaneBindings.js';
import type {DispatchAuthorizeRequest, DispatchRoutesRequest, RemainingGate} from './dispatchAuthorizationContracts.js';
import {WatchDispatchAuthorizer} from './WatchDispatchAuthorizer.js';

const ROUTING_POLICY = 'coordinator/routing-policy.json';
const MAX_POLICY_BYTES = 64 * 1024;

export type DispatchCommandRequest =
    | {readonly form: 'subjects'}
    | {readonly form: 'authorize'; readonly request: DispatchAuthorizeRequest}
    | {readonly form: 'routes'; readonly request: DispatchRoutesRequest};

export class DispatchAuthorizationService {
    constructor(
        private readonly preflight: Pick<WatchPreflight, 'run'> = new WatchPreflight(),
        private readonly catalog: RuntimeCatalog = new RuntimeCatalog()
    ) {}

    async run(query: WatchPreflightQuery, command: DispatchCommandRequest): Promise<JsonObject> {
        const lane = await this.preflight.run(query);
        try {
            return await this.dispatch(lane, command);
        } catch (error) {
            if (error instanceof WatchDispatchRefusal || error instanceof WatchtowerError) throw error;
            // An unreadable queue, hold, or journal document reaches here with its owner's own message.
            throw new WatchDispatchRefusal('DISPATCH_AUTHORIZE_LANE_STATE_INVALID', error instanceof Error ? error.message : String(error));
        }
    }

    private async dispatch(lane: WatchPreflightResult, command: DispatchCommandRequest): Promise<JsonObject> {
        const authorizer = await createDispatchAuthorizer(lane, this.catalog);
        const head = {schemaVersion: 1, laneId: lane.lane.laneId};
        if (command.form === 'subjects') {
            const {index, projection} = authorizer.subjects();
            return {...head, subjects: {index: {...index}, projection: {...projection}}};
        }
        const {apply} = command.request;
        if (command.form === 'routes') {
            const {routes, files} = authorizer.installRoutes(command.request);
            return {...head, applied: apply, files: files.map((file) => ({...file})), ...(apply ? {} : {workerRoutes: parsed(routes)})};
        }
        const result = await authorizer.authorize(command.request);
        return {
            ...head, batchId: command.request.batchId, applied: apply, proposalId: result.proposalId, expiresAt: result.expiresAt,
            // Reached only when the validator accepted; a rejection is a refusal with its own code.
            validation: {valid: true, origin: 'M0-system', decisionClass: 'M0', proposalType: 'select-ready-batch', effect: 'dispatch-batch'},
            replacedProposalId: result.replacedProposalId, files: result.files.map((file) => ({...file})),
            remainingGates: result.remainingGates.map((gate) => ({...gate})),
            ...(apply ? {} : {capsule: parsed(result.capsule), workerRoutes: result.routes === null ? null : parsed(result.routes)})
        };
    }
}

export async function createDispatchAuthorizer(
    preflight: WatchPreflightResult, catalog: RuntimeCatalog
): Promise<WatchDispatchAuthorizer> {
    const {lane, indexId} = preflight;
    // No task runs, so no environment is needed: the context only opens the pinned catalog.
    const context = runtimeContext(preflight, catalog, {path: '', home: ''});
    const pack = await loadDispatchPack(lane.laneDir, indexId);
    const readySet = new WatchReadySetProjection({laneId: lane.laneId, laneDir: lane.laneDir, indexId});
    return new WatchDispatchAuthorizer({
        context, indexId, pack, policyVersion: () => readPolicyVersion(lane.laneDir),
        checkouts: () => laneBindings(preflight).checkouts, clock: {now: () => new Date()},
        remainingGates: async (batchId, route) => [
            ...await readiness(readySet, batchId), ...launchGates(batchId, route, context, pack, laneBindings(preflight)),
            ...await driftGate(batchId, context.laneDir, pack, laneBindings(preflight))
        ]
    });
}

/** The watcher dispatches only a unique ready batch, so an early authorization waits. */
async function readiness(readySet: WatchReadySetProjection, batchId: string): Promise<readonly RemainingGate[]> {
    const {classification, candidateBatchIds} = await readySet.project();
    if (classification === 'unique' && candidateBatchIds[0] === batchId) return [];
    return [{reason: 'WATCH_DISPATCH_NOT_READY',
        detail: `The ready set is ${classification} [${candidateBatchIds.join(', ')}]; the watcher dispatches ${batchId} only when it is the one candidate.`}];
}

function launchGates(
    batchId: string, route: WorkerRoute | null, context: LaneRuntimeContext, pack: DispatchPack, bindings: DispatchLaneBindings
): readonly RemainingGate[] {
    if (route === null) return [{reason: 'WATCH_DISPATCH_ROUTE_MISSING', detail: `No worker route for ${batchId} is installed.`}];
    try {
        if (lanePinnedDispatchRuntime.accepts(context, workerLaunchParameters({batchId, route, pack, ...bindings}))) return [];
    } catch (error) {
        if (!(error instanceof WatchDispatchRefusal)) throw error;
        return [{reason: error.reason, detail: error.message}];
    }
    return [{reason: 'WATCH_DISPATCH_RUNTIME_UNSUPPORTED',
        detail: `The lane's pinned runtime ${context.runtimeVersion} cannot launch a worker; 0.1.4 is the first that can.`}];
}

async function driftGate(
    batchId: string, laneDir: string, pack: DispatchPack, bindings: DispatchLaneBindings
): Promise<readonly RemainingGate[]> {
    const detail = await findDispatchDrift({pack, batchId, acceptedBatchIds: verifiedAcceptedTargets(laneDir), ...bindings});
    return detail === null ? [] : [{reason: 'WATCH_DISPATCH_BASELINE_DRIFT', detail}];
}

function readPolicyVersion(laneDir: string): string {
    const text = new ContainedLaneReadFileStore().readRequired(laneDir, ROUTING_POLICY, MAX_POLICY_BYTES);
    let value: unknown;
    try { value = JSON.parse(text); } catch { value = null; }
    const version = typeof value === 'object' && value !== null ? Reflect.get(value, 'policyVersion') as unknown : undefined;
    if (typeof version === 'string' && version.length > 0) return version;
    throw new WatchDispatchRefusal('DISPATCH_AUTHORIZE_LANE_STATE_INVALID', `${ROUTING_POLICY} names no policy version.`);
}

function parsed(text: string): JsonValue {
    return JSON.parse(text) as JsonValue;
}
