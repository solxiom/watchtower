/**
 * Builds the typed `dispatch-worker` request for one batch and proves the
 * lane's pinned runtime accepts it.
 *
 * The proof happens before any lock or journal record: a runtime that predates
 * the operation would otherwise be discovered after `attempted` is journaled,
 * leaving an uncertain effect for a launch that could never have started.
 */
import {join} from 'node:path';
import type {LaneRuntimeContext} from '../../../../contracts/taskRuntime.js';
import type {JsonObject} from '../../../../contracts/types.js';
import {isWorkerTargetName, type WorkerRoute} from '../../../../contracts/workerRoutes.js';
import {resolveDeclaredAction, type EffectActionResolver} from '../../../effect/index.js';
import {pinnedTarget} from '../../../index/assembly/IndexBuildEffectAuthority.js';
import {compileSchemaValidator} from '../../runtime/laneTaskSchemaValidation.js';
import {LaneTaskCatalog, nodeRuntimeFileSystem} from '../../runtime/index.js';
import {WatchDispatchRefusal} from './watchDispatchContracts.js';
import type {DispatchPack} from './watchDispatchPack.js';

export interface WorkerLaunchInput {
    readonly batchId: string;
    readonly tmuxPrefix: string;
    readonly route: WorkerRoute;
    readonly pack: DispatchPack;
    /** Absolute pack directory. */
    readonly packRoot: string;
    readonly checkouts: ReadonlyMap<string, string>;
}

/** One name per batch, so tmux itself refuses a second session and recovery knows which one to look for. */
export function workerSessionName(tmuxPrefix: string, batchId: string): string {
    return `${tmuxPrefix}-batch-${batchId}`;
}

export function workerLaunchParameters(input: WorkerLaunchInput): JsonObject {
    const {batchId, route} = input;
    const batch = input.pack.batches.get(batchId);
    const checkout = batch === undefined ? undefined : input.checkouts.get(batch.primaryRepository);
    const session = workerSessionName(input.tmuxPrefix, batchId);
    if (batch === undefined || checkout === undefined || !isWorkerTargetName(batchId) || !isWorkerTargetName(session)) {
        throw new WatchDispatchRefusal('WATCH_DISPATCH_TARGET_INVALID',
            `${batchId} has no bound checkout or cannot name a tmux session.`);
    }
    return {
        schemaVersion: 1, operation: 'dispatch-worker', batchId, session, osUser: route.osUser,
        cliAdapterId: route.cliAdapterId, model: route.model, effort: route.effort,
        checkout, workBrief: join(input.packRoot, batch.workBrief)
    };
}

/** The lane-pinned catalog, opened per use so no lane's bytes are cached for another. */
export interface PinnedDispatchRuntime {
    readonly target: (context: LaneRuntimeContext) => ReturnType<typeof pinnedTarget>;
    readonly actions: (context: LaneRuntimeContext) => EffectActionResolver;
    readonly accepts: (context: LaneRuntimeContext, parameters: JsonObject) => boolean;
}

export const lanePinnedDispatchRuntime: PinnedDispatchRuntime = Object.freeze({
    target: ({laneDir, runtimeRoot}: LaneRuntimeContext) => pinnedTarget(laneDir, runtimeRoot),
    actions: (context: LaneRuntimeContext) => ({resolveAction: (actionId: string) => openCatalog(context).resolveAction(actionId)}),
    accepts: (context: LaneRuntimeContext, parameters: JsonObject) => {
        const catalog = openCatalog(context);
        const {inputSchema} = catalog.resolveAction(resolveDeclaredAction('dispatch-batch').actionId);
        return compileSchemaValidator(catalog.readCheckedSchema(inputSchema, nodeRuntimeFileSystem))?.validate(parameters) === true;
    }
});

function openCatalog({laneDir, runtimeRoot}: LaneRuntimeContext): LaneTaskCatalog {
    return LaneTaskCatalog.open(pinnedTarget(laneDir, runtimeRoot), runtimeRoot, nodeRuntimeFileSystem);
}
