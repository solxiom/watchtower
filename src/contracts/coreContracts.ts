/** Core lane, routing, error, event, and read/status contract surface. */
export {
    ERROR_DEFINITIONS,
    MAX_CONTEXT_VALUE_LENGTH,
    WatchtowerError,
    createWatchtowerError,
    isErrorCode
} from './errors.js';
export type {ErrorCode, ErrorContext, ErrorContextInput, WatchtowerErrorPayload} from './errors.js';
export {
    ROUTING_CAPABILITY_CLASSES,
    ROUTING_DECISION_CLASSES
} from './routing.js';
export type {
    RouteSelection,
    RoutingCapabilityClass,
    RoutingClassification,
    RoutingDecisionClass,
    RoutingEndpointCandidate,
    RoutingGuardFacts,
    RoutingRule
} from './routing.js';
export {
    EXIT_CONFLICT,
    EXIT_INTERNAL,
    EXIT_INVALID_INPUT,
    EXIT_NOT_FOUND,
    EXIT_UNAVAILABLE,
    errorCodeExitCodes,
    exitCodeFor
} from './exitCodes.js';
export type {ExitCode} from './exitCodes.js';
export {roleEventCompatibility, validateEventCompatibility, WORKER_EVENT_JOURNAL_PATH} from './events.js';
export type {WorkerEventRecord} from './events.js';
export type {
    AccessMode,
    ClaimMode,
    CommandEnvelope,
    CommandError,
    CommandErrorDetails,
    CommandResult,
    EnvelopeValidationResult,
    EnvConfigResult,
    HealthStatus,
    ImplementationPackRef,
    JsonArray,
    JsonObject,
    JsonValue,
    LaneKind,
    LaneLifecycle,
    LaneManifestV1,
    MembershipIndexResult,
    MembershipWarning,
    MembershipWarningReason,
    LaneRef,
    LaneRelationSet,
    LaneStateResult,
    ParseDiagnostic,
    ParserDiagnosticCode,
    ReadModelLaneLifecycle,
    RepositoriesLocalV1,
    RepositoryBinding,
    RepositoryMembership,
    RepositoryRef,
    ResolvedLane,
    ResourceClaim,
    WorkerEventRole,
    WorkerEventType,
    WorkerEventPayloadV1,
    WorkerEventV1,
    WorkspaceContext,
    WorkspaceResolution,
    WorktreeMode
} from './types.js';
export type {
    DoctorCheck,
    DoctorCheckId,
    DoctorCheckStatus,
    DoctorLaneView,
    DoctorReport,
    DoctorSummary
} from './doctorModels.js';
export type {
    LaneStatusV1,
    StatusActiveBatchView, StatusBatchPhase, StatusBatchProgress, StatusBatchView, StatusBatchWorker,
    StatusConflictView,
    StatusCoordinatorView,
    StatusDiagnostics,
    StatusEventView,
    StatusIndexState,
    StatusPackIndexView,
    StatusPackIntegrityView,
    StatusPackIntegrityState,
    StatusLaneView,
    StatusLifecycleView,
    StatusOperatorSessionsView,
    StatusRelatedLane,
    StatusRepositoryView,
    StatusRuntimeView,
    StatusRuntimeIndexView,
    StatusWarning,
    StatusWarningCode,
    StatusWatcher,
    StatusWorkerSession,
    StatusWorkerSessions
} from './statusModels.js';
export type {StatusObserverView} from './watchObserver.js';
export type {
    ConfigResolutionSources,
    LaneConflictState,
    LaneListDiagnostics,
    LaneListItem,
    LaneListPage,
    LaneListWarning,
    LaneSelectionSource,
    RepositoryBindingView,
    ResolvedConfigDiagnostics,
    ResolvedConfigPaths,
    ResolvedConfigV1
} from './readModels.js';
