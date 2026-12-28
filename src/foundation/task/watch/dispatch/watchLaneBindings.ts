/**
 * What a preflighted lane resolves to for a dispatch: its runtime context, and
 * where its pack and checkouts are now. Preflight proved the lane, the runtime
 * root, and the index generation; nothing here rediscovers them.
 */
import {join} from 'node:path';
import type {LaneRuntimeBaseEnvironment, LaneRuntimeContext} from '../../../../contracts/taskRuntime.js';
import type {RepositoryBinding} from '../../../../contracts/types.js';
import {readRepositoryBindings} from '../../../bindings/index.js';
import {buildLaneFilePath} from '../../../paths/index.js';
import {LaneConfigProjectionReader, LaneInstallIdentityReader} from '../../../read/index.js';
import type {RuntimeCatalog} from '../../../runtime/index.js';
import type {WatchPreflightResult} from '../WatchPreflight.js';
import {WatchDispatchRefusal} from './watchDispatchContracts.js';

export interface DispatchLaneBindings {
    readonly tmuxPrefix: string;
    readonly packRepositoryRoot: string;
    readonly packPath: string;
    readonly packRoot: string;
    readonly checkouts: ReadonlyMap<string, string>;
}

export function runtimeContext(
    {lane, runtimeRoot, runtimeVersion}: WatchPreflightResult, catalog: RuntimeCatalog,
    baseEnvironment: LaneRuntimeBaseEnvironment
): LaneRuntimeContext {
    const {knowledgeVersion} = new LaneInstallIdentityReader().read(lane.laneDir);
    return Object.freeze({
        workspace: lane.controlHome, laneId: lane.laneId, initiativeId: lane.initiativeId, laneSlug: lane.slug,
        laneDir: lane.laneDir, homeRepositoryId: lane.manifest.controlHomeRepository,
        repositoriesFile: buildLaneFilePath(lane.laneDir, 'repositories.local.json'),
        runtimeRoot, runtimeVersion, knowledgeRoot: catalog.getKnowledgeRoot(knowledgeVersion), baseEnvironment
    });
}

/** The lane's repositories in declared order, each observed on its declared branch. */
export function laneRepositories({lane}: WatchPreflightResult): readonly RepositoryBinding[] {
    return readRepositoryBindings(buildLaneFilePath(lane.laneDir, 'repositories.local.json'), lane.manifest.repositories);
}

/** Read per dispatch, so a moved or rebound checkout is never launched into from memory. */
export function laneBindings(preflight: WatchPreflightResult): DispatchLaneBindings {
    const {lane} = preflight;
    const checkouts = new Map(laneRepositories(preflight).map(({id, path}) => [id, path]));
    const pack = lane.manifest.implementationPack;
    const packRepositoryRoot = pack === undefined ? undefined : checkouts.get(pack.repository);
    if (pack === undefined || packRepositoryRoot === undefined) {
        throw new WatchDispatchRefusal('WATCH_DISPATCH_TARGET_INVALID', 'The lane binds no implementation-pack repository.');
    }
    const {TMUX_PREFIX: tmuxPrefix} = new LaneConfigProjectionReader().read(lane.laneDir, lane.controlHome, lane.manifest).config;
    return {tmuxPrefix, checkouts, packRepositoryRoot, packPath: pack.path, packRoot: join(packRepositoryRoot, pack.path)};
}
