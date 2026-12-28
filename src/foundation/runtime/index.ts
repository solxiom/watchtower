// Public surface of the runtime capability tree.
// Deliberately NOT exported from this barrel:
//   - leaf process port internals (see runtime/leaf/index.ts)
export {RuntimeCatalog} from './catalog/index.js';
export type {RuntimeCatalogOptions} from './catalog/index.js';
export {ManagedAssets, LaneTaskProfileInstaller, PackagedRuntimeStager} from './distribution/index.js';
export type {ManagedAssetsOptions, LaneTaskProfileInstallRequest, PackagedRuntimeStagerOptions} from './distribution/index.js';
export {
    COMPATIBILITY_NAMES,
    resolveCompatibilityName,
    resolveCompatibilityNameFrom,
    requireCompatibilityAction,
    nodeManagedLinkFileSystem,
    parseInstallManifest,
    readStagedRuntimeManifest
} from './distribution/index.js';
export type {
    CompatibilityNameTable,
    ManagedLinkFileSystem,
    ManagedLinkSourceKind,
    ManagedLinkSourceObservation
} from './distribution/index.js';
export {RuntimeKnowledgeManifestValidator} from './knowledge/index.js';
export {parseKnowledgeManifest, parseRuntimeManifest} from './knowledge/index.js';
export {isManagedBinPath} from './distribution/index.js';
export {grantExecutingTaskLeafCapability} from './leaf/index.js';
export type {TaskLeafGrantOptions} from './leaf/index.js';
export {TmuxPaneReader} from './tmuxPane/index.js';
export type {TmuxPaneReaderOptions} from './tmuxPane/index.js';
export {HermesEndpointAdapter, ToollessClaudeEndpoint} from './endpoint/index.js';
export type {ToollessClaudeOptions, ToollessClaudeRequest} from './endpoint/index.js';
