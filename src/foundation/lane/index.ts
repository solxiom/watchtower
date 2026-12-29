// Public surface of the lane capability tree.
export {
    buildLaneLayout,
    generateLaneConfig,
    generateLaneManifest,
    generateInstallManifest,
    generateRepositoriesLocal
} from './store/index.js';
export type {
    InstallManifestInputs,
    LaneFile,
    LaneLayout,
    LaneLayoutInputs,
    LaneManagedLink,
    RuntimeAssetRef
} from './store/index.js';
export {commitLane, rollbackStaging, TransactionalWriteError} from './writer/index.js';
export type {WriteError, WriteResult, WriteStage} from './writer/index.js';

/**
 * LC-11's single `wt init` effect orchestrator: the one composition that turns
 * an accepted `InitPlan` into a live lane through the accepted LC-02…LC-09
 * owners. `InitCommand` reaches it through this capability barrel.
 */
export {InitEffect, createInitEffect, createInitEffectPorts, projectLaneState} from './init/index.js';
export type {
    InitEffectCompositionOptions, InitEffectPhase, InitEffectPorts, InitEffectRequest, InitEffectResult,
    InitEffectWarning, InitLaneLifecycle
} from './init/index.js';
export {
    buildCoordinatorBaseline,
    composeLaneLayoutWithCoordinatorBaseline,
    buildContextPolicyDocument,
    buildDurableRoots,
    classifyRoute,
    selectRouteEndpoint,
    verifyRoutingPolicy,
    nodeKnowledgeProvenanceHost,
    resolveInstalledKnowledgeTag
} from './coordinator/index.js';
export {CoordinatorReadService, LaneBatchEvidenceReader} from './coordinator/index.js';
export type {CoordinatorReadQuery, CoordinatorReadServiceOptions} from './coordinator/index.js';
export type {
    ContextPolicyDocument,
    CoordinatorBaselineInputs,
    CoordinatorBaselineLayout,
    CoordinatorRoutingPolicy,
    InstalledKnowledgeTag,
    KnowledgeProvenancePort,
    OperatorSessionPolicy,
    RoutingPolicyDocument,
    EndpointSelectionInput,
    InstalledRoutingPolicyArtifact,
    InstalledRoutingPolicyManifest,
    RouteClassificationInput,
    RoutingPolicyVerificationInput,
    RoutingPolicyVerificationResult,
    VerifiedRoutingPolicy
} from './coordinator/index.js';
export {
    Ca10CoordinatorEffectAuthority, SpecificationResolutionReadService,
    createDefaultCoordinatorMutationComposition, permittedProposalTypes
} from './coordinator/index.js';
export type {
    CoordinatorEffectAuthority, CoordinatorMutationComposition, CoordinatorMutationRequestSource,
    CoordinatorMutationResolution, CoordinatorMutationSelection, SpecificationResolutionReadOptions
} from './coordinator/index.js';

/**
 * Read-side surface of the CA-13 coordinator queue/cursor projections and the
 * CA-15 operator-session store. Exported so the CA-31 diagnostic providers can
 * reach the accepted owners through this capability barrel instead of reaching
 * into `lane/coordinator/**` internals.
 */
export {readCursorDocument, readQueueDocument} from './coordinator/index.js';
export type {QueueFileSystem} from './coordinator/index.js';
export {SessionStore, OperatorSessionError} from './coordinator/index.js';
export type {
    OperatorSession, SessionJournalReadResult, TurnRecord
} from './coordinator/index.js';

/**
 * CA-24's session command capsule, exposed through this capability barrel so
 * the `wt coordinator session`/`ask` front doors reach the accepted owners
 * without importing `lane/coordinator/**` internals.
 */
export {
    DurableAttachmentSessionPort, OperatorSessionAmendmentService, OperatorSessionApplyService,
    OperatorSessionCompactionService, OperatorSessionEntryService, OperatorSessionLifecycleService,
    OperatorSessionReadService, ASK_PROJECTION_FORM_ID, DEFAULT_COMPACT_OPTIONS, MAX_EXPORT_RECORDS, interactiveTerminal,
    sessionCapsuleRelativePath
} from './coordinator/index.js';
export type {
    AmendmentRequestInput, AskRequest, PreparedAttachment, PreparedAttachmentResult,
    SessionCommandQuery, SessionEntryRequest
} from './coordinator/index.js';

export {WorkerEventWriter} from './workerEvents/index.js';
export {WorkerSignalEmitter, WorkerSignalInbox} from './workerSignals/index.js';
export type {EmittedWorkerSignal} from './workerSignals/index.js';
