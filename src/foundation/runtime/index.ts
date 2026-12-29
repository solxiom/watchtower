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
// A question about this host; it gives no way to start anything.
export {canContainRuns} from './leaf/ContainedRun.js';
export type {TaskLeafGrantOptions} from './leaf/index.js';
export {ObserverAgentSession, TmuxPaneReader} from './tmuxPane/index.js';
export type {ObserverAgentAddress, ObserverAgentLaunch, ObserverAgentSessionOptions, ObserverSendOutcome, TmuxPaneReaderOptions} from './tmuxPane/index.js';
export {HermesEndpointAdapter, ObserverModelEndpoint} from './endpoint/index.js';
export type {ObserverModelEndpointOptions, ObserverModelRequest} from './endpoint/index.js';
