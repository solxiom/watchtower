/** Public contract surface assembled from capability-owned contract facades. */
export {
    ERROR_DEFINITIONS, MAX_CONTEXT_VALUE_LENGTH, WatchtowerError, createWatchtowerError, isErrorCode,
    ROUTING_CAPABILITY_CLASSES, ROUTING_DECISION_CLASSES,
    EXIT_CONFLICT, EXIT_INTERNAL, EXIT_INVALID_INPUT, EXIT_NOT_FOUND, EXIT_UNAVAILABLE,
    errorCodeExitCodes, exitCodeFor, roleEventCompatibility, validateEventCompatibility,
    WORKER_EVENT_JOURNAL_PATH
} from './coreContracts.js';
export type {
    ErrorCode, ErrorContext, ErrorContextInput, WatchtowerErrorPayload,
    RouteSelection, RoutingCapabilityClass, RoutingClassification, RoutingDecisionClass,
    RoutingEndpointCandidate, RoutingGuardFacts, RoutingRule, ExitCode, WorkerEventRecord,
    AccessMode, ClaimMode, CommandEnvelope, CommandError, CommandErrorDetails, CommandResult,
    EnvelopeValidationResult, EnvConfigResult, HealthStatus, ImplementationPackRef,
    JsonArray, JsonObject, JsonValue, LaneKind, LaneLifecycle, LaneManifestV1,
    MembershipIndexResult, MembershipWarning, MembershipWarningReason, LaneRef, LaneRelationSet,
    LaneStateResult, ParseDiagnostic, ParserDiagnosticCode, ReadModelLaneLifecycle,
    RepositoriesLocalV1, RepositoryBinding, RepositoryMembership, RepositoryRef, ResolvedLane,
    ResourceClaim, WorkerEventRole, WorkerEventType, WorkerEventPayloadV1, WorkerEventV1,
    WorkspaceContext, WorkspaceResolution, WorktreeMode,
    DoctorCheck, DoctorCheckId, DoctorCheckStatus, DoctorLaneView, DoctorReport, DoctorSummary,
    LaneStatusV1, StatusActiveBatchView, StatusBatchPhase, StatusBatchProgress, StatusBatchView, StatusBatchWorker, StatusObserverView,
    StatusConflictView, StatusCoordinatorView, StatusDiagnostics,
    StatusEventView, StatusIndexState, StatusPackIndexView, StatusPackIntegrityView,
    StatusPackIntegrityState, StatusLaneView, StatusLifecycleView, StatusOperatorSessionsView,
    StatusRelatedLane, StatusRepositoryView, StatusRuntimeView, StatusRuntimeIndexView,
    StatusWarning, StatusWarningCode, StatusWatcher, StatusWorkerSession, StatusWorkerSessions,
    ConfigResolutionSources, LaneConflictState, LaneListDiagnostics, LaneListItem, LaneListPage,
    LaneListWarning, LaneSelectionSource, RepositoryBindingView, ResolvedConfigDiagnostics,
    ResolvedConfigPaths, ResolvedConfigV1
} from './coreContracts.js';
export {
    PROMOTED_TUI_NATIVE_INTEGRITY, PROMOTED_TUI_TARGET, TUI_ADAPTER_CONTRACT_REVISION, TUI_ENGINE_PACKAGES, validateTuiFeasibilityDecision
} from './tuiAdapter.js';
export {
    measureTuiCells, normalizeTuiMouseSelection, reduceAttention, resolveLaneEntry, resolveTuiColorMode
} from './tuiShell.js';
export type {
    TuiActionContext, TuiActionDescriptor, TuiActionResolution, TuiAttentionItem, TuiAttentionPriority,
    TuiColorMode, TuiConversationViewModel, TuiDisplayPreferences, TuiFocusIntent, TuiFocusTarget,
    TuiFocusScope, TuiFocusScopeKind, TuiFocusTransition, TuiHeaderViewModel, TuiInspectorSide, TuiInspectorViewModel, TuiLaneCandidate,
    TuiLaneEntry, TuiLayout, TuiLayoutMode, TuiOverlayViewModel, TuiPreferenceDiagnostic,
    TuiPreferenceLoadResult, TuiRegion, TuiSemanticToken, TuiShellViewModel, TuiTheme, TuiThemeName,
    TuiAnimationPolicy
} from './tuiShell.js';
export {
    BASELINE_TERMINAL_MODE, FULLSCREEN_TERMINAL_MODE, PROMOTED_TUI_PTY_MATRIX, qualifyTuiPtyTuple, reconcileTuiPtyMatrix,
    TUI_CATALOG_DIMENSIONS, TUI_CONTENT_LIMITS, TUI_CONTENT_SURFACES, TUI_MIGRATION_LIMITS, TUI_RESTORE_REASONS,
    TUI_SANITIZER_FINDINGS, TUI_SEMANTIC_STATE_LABELS, TUI_SEMANTIC_STATES, TUI_SIGNALS, TUI_TERMINAL_REASONS,
    TUI_VISUAL_CATALOG_STATES, TuiTerminalError, qualifyTuiCacheEntry, retainPreferenceBackups
} from './tuiAccessibility.js';
export type {
    TuiBackupRetention, TuiPreferenceBackup, TuiAccessibleRegion, TuiAccessibleView, TuiAnnouncement, TuiCacheDecision, TuiCacheEntryIdentity,
    TuiCatalogDimension, TuiClipboardDecision, TuiClipboardRequest, TuiContentSurface, TuiHyperlinkDecision,
    TuiInstallPath, TuiInterruptStage, TuiLifecyclePhase, TuiMatrixReconciliation, TuiPtyInvocation,
    TuiPtyQualification, TuiPtyTuple, TuiRestoreOutcome, TuiRestoreReason, TuiSanitizedText, TuiSanitizerFinding,
    TuiSemanticState, TuiSignalAction, TuiSignalName, TuiSignalOutcome, TuiTerminalModeState, TuiTerminalPort, TuiTerminalReason
} from './tuiAccessibility.js';
export type {
    NirvanaTuiAdapter, TuiBootstrapStrategy, TuiCapabilities, TuiCell, TuiCloseReason,
    TuiEnginePackage, TuiFeasibilityDecision, TuiFeasibilityVerdict, TuiFrame, TuiInputEvent,
    TuiOpenOptions, TuiRuntimeTarget, TuiSize, TuiSurface
} from './tuiAdapter.js';

export {
    PACK_DRIFT_CODES, PACK_REJECTION_REASONS, PACK_INDEX_REASONS, packIndexRejection,
    INDEX_QUERY_REASONS, IndexQueryError
} from './packContracts.js';
export type {
    AcceptedInputObservation, ConsumedPack, DriftObservations, ExtraPackEntryObservation,
    PackAcceptedInput, PackClaimPath, PackConsumerAccepted, PackConsumerRejection,
    PackConsumerResult, PackDriftCode, PackDriftFinding, PackDriftResult, PackDriftSeverity,
    PackRejectionReason, PackSourceBaseline, SealedFile, SealedFileObservation,
    SealedFilePresence, Sha256Digest, SourceBaselineObservation,
    PackIndexCompileAccepted, PackIndexCompileResult, PackIndexManifest, PackIndexPointer,
    PackIndexReason, PackIndexRejection, ArtifactIndexEntry, BatchesByIdsResult, BatchIndexEntry,
    BatchQueryPage, BatchQueryParams, BatchRepositoryClaim, BatchRequirementRelation,
    BoundedContext, ContextAssemblyOptions, DependencyEdge, DependencyResult, IndexQueryReason,
    ProofIndexEntry, QueryPage, RepositoryIndexEntry, RequirementIndexEntry,
    RequirementQueryPage, RequirementQueryParams
} from './packContracts.js';

export {
    RUNTIME_KNOWLEDGE_MANIFEST_REASONS, RuntimeKnowledgeManifestError,
    RUNTIME_CATALOG_REASONS, RuntimeCatalogError, NIRVANA_CLOSURE_REASONS, NirvanaClosureError,
    JOURNAL_REASONS, JournalError, LANE_TASK_RUNTIME_REASONS, LaneTaskRuntimeError,
    LEAF_RUNTIME_REASONS, LeafRuntimeError, MANAGED_ASSETS_REASONS, ManagedAssetsError,
    MIGRATION_REGISTRY_REASONS
} from './runtimeContracts.js';
export type {
    KnowledgeManifestV1, KnowledgeProvenanceEvidence, ManifestAsset, ManifestAssetMode,
    ManifestAssetObservation, ManifestVerificationFailure, ManifestVerificationResult,
    ManifestVerificationSuccess, RuntimeKnowledgeManifestReason, RuntimeKnowledgeManifestV1,
    RuntimeManifestV1, RuntimeCatalogReason,
    NirvanaClosureArtifact, NirvanaClosureDependency, NirvanaClosureFailure, NirvanaClosurePackage,
    NirvanaClosureReason, NirvanaClosureResult, NirvanaClosureSource, NirvanaClosureSuccess,
    NirvanaDependencyClosureManifest,
    BatchProjection, BoundedEventPage, CorruptionReport, CycleProjection, DurableEvent,
    DurableEventPage, JournalCheckpoint, JournalReason, LaneEventSummary, ReadyBatchDescriptor,
    ReadySetProjection,
    LaneRuntimeBaseEnvironment, LaneRuntimeContext, LaneRuntimeLeaf, LaneTaskBinding,
    LaneTaskCancelled, LaneTaskCompleted, LaneTaskEvent, LaneTaskEventCategory, LaneTaskFailed,
    LaneTaskInvocation, LaneTaskMutationClass, LaneTaskRunResult, LaneTaskRuntimeReason,
    PinnedTaskRuntimeTarget, LeafCancelled, LeafCompleted, LeafFailed, LeafInvocation,
    LeafInvocationResult, LeafRuntimeReason, TaskLeafCapability, TaskLeafRequest,
    InstallManifestV1, ManagedAssetDeclaration, ManagedAssetsReason, ManagedLinkFinding,
    ManagedLinkFindingStatus, ManagedLinkOutcome, ManagedLinkResult, ValidationResult,
    AssetClassification, AssetClassificationEntry, CompatibilityMatrix, RuntimeKnowledgeCompatibility,
    SchemaCompatibility, UpgradeAssetDeclaration, UpgradePlan, UpgradePlannerInput,
    MigrationRebuildAdapter, MigrationRebuildContext, MigrationRegistryOptions, MigrationSnapshot,
    MigrationSnapshotEntry, MigrationStageResult, MigrationStagingPlan, MigrationStepDefinition,
    PreservationPolicy, SchemaVersion, ApplyResult, DowngradeGuardReason, DowngradeGuardResult,
    OldManifestStatus, RecoveryResult, StagedAssetRecord, UpgradeApplyFailure, UpgradeApplyReason
} from './runtimeContracts.js';

export {isEndpointReservationAuthority, OPENCODE_ENDPOINT_REASONS, HERMES_ENDPOINT_REASONS} from './endpointContracts.js';
export type {
    CapacityPoolSnapshot, CapacityPoolUsage, EndpointAvailabilityStatus, EndpointCapabilityClass,
    EndpointCapabilities, EndpointConformance, EndpointContextClass, EndpointFingerprint,
    EndpointProfile, EndpointReasoningClass, EndpointSupportMode, EligibilityFacts, EligibilityReason,
    EligibilityRequirements, EligibilityResult, EndpointReservationAuthorization,
    EndpointReservationCurrentState, EndpointReservationEvidence, EndpointReservationRecord,
    EndpointReservationReason, EndpointReservationState, EndpointReservationAuthority,
    OpenCodeDecisionFailure, OpenCodeDecisionOutcome, OpenCodeDecisionRequest, OpenCodeDecisionResult,
    OpenCodeEndpointAdapterOptions, OpenCodeEndpointReason, HermesEndpointIdentity,
    HermesEndpointOptions, HermesEndpointReason, HermesEndpointStatus, HermesInvokeFailure,
    HermesInvokeRequest, HermesInvokeResult, HermesInvokeSuccess, HermesProcessPort,
    HermesProcessRequest, HermesProcessResult, HermesProbeRequest, HermesProbeResult
} from './endpointContracts.js';

export {
    EFFECT_TYPES, PROPOSAL_ORIGINS, PROPOSAL_REASONS, PROPOSAL_TYPES,
    EFFECT_PHASES, EFFECT_PHASE_EVENT_TYPES, EFFECT_REASONS, EffectExecutionError,
    BROKER_REASONS, BROKER_REFERENCE_KINDS,
    COORDINATOR_QUEUE_REASONS, CoordinatorQueueError, CYCLE_PHASE_EVENTS,
    TRIGGER_CLASSES, TRIGGER_CLASS_PRIORITY
} from './coordinatorContracts.js';
export type {
    DecisionBoundedContext, DecisionCapabilityClass, DecisionClass, DecisionEnvelope, EnvelopeBatch,
    EnvelopeBudget, EndpointAvailability, EnvelopeReference, EnvelopeDigest, EnvelopeTrigger,
    EvidenceReference, EvidenceSource, IndexBatchSummary, IndexContextSection, JournalContextSection,
    JournalEventReference, LaneProjection, PackIndexProvenance, ProjectionSummary,
    RoutingContextSection, UntrustedContentEntry, UntrustedSection,
    AdmitPackAmendmentBody, ClassifyRejectBody, DecisionProposal, EffectType, EscalateBody,
    GrantSessionBudgetBody, OpenCorrectionBody, PlaceHoldBody, ProposalBody, ProposalOrigin,
    ProposalReason, ProposalType, ProposalValidationResult, ProposeReconciliationBody,
    ProposeSpecificationResolutionBody, ReleaseHoldBody, RequestedEffect, RequestPackAmendmentBody,
    RequestRerouteBody, ResumeSpecificationBlockedSessionBody, SelectCorrectionRouteBody,
    SelectReadyBatchBody, ValidationError, ValidationWarning,
    DeclaredRuntimeAction, EffectApplied, EffectJournalPayload, EffectJournalRecord, EffectPhase,
    EffectPlan, EffectReason, EffectRefused, EffectReplayed, EffectScope, EffectOutcome,
    EffectUncertain, EnvelopeDiscard, InvocationEnvelopeDocument,
    BrokerContentProvenance, BrokerPage, BrokerQueryBounds, BrokerReason, BrokerReferenceKind,
    BrokerReferenceRequest, BrokerResponse, BudgetLimitLevel, CapacityPoolLedgerState,
    ContextRequestedAppendResult, ContextRequestedAppendStatus, ContextRequestedEvent,
    CycleBudgetCheck, CycleBudgetDebit, CycleBudgetLimits, CycleBudgetResult, CycleBudgetState,
    EndpointUsageLimits, EndpointUsageRecord, TelemetryQuality,
    ActiveResourceClaim, BlockedBatch, BlockingReason, BlockingReasonCode, CandidateRepositoryBinding,
    CapacityReservation, ClaimBlocker, ClaimBlockerKind, ClaimConflictReason, ClaimConflictReport,
    EndpointRouteStatus, OwnedRepositoryBinding, ReadySetClassification, ReadySetParams,
    ReadySetPopulationReason, ReadySetProjectionParseResult, ReadySetResult, WritableConflictReport,
    CoordinatorQueueDocument, CoordinatorQueueReason, CoordinatorTrigger, DequeueRefused,
    DequeueResult, DequeueTaken, EnqueueAccepted, EnqueueRefused, EnqueueResult, ImpactScopedHold,
    OpenCycleReservation, QueueEntry, TriggerClass,
    CoordinatorCursorDocument, CursorAdvanceAuthority, CursorAdvanceRefused, CursorAdvanceResult,
    CursorAdvanced, CycleRecoveryAction, CycleRecoveryPlan, CyclePhaseEvent, EscalationAdmission,
    JournalStream, JournalStreamPosition, M0Disposition, ReplayRecoveryReport, TriggerCandidate,
    UncertainEscalation, WatcherPollReport, WatcherStreamProgress
} from './coordinatorContracts.js';

export {
    SESSION_CAPSULE_OMISSIONS, SESSION_DECISION_CLASSES, SESSION_INDEX_REASONS,
    SESSION_LIFECYCLE_STATES, SESSION_ORIGINS, SESSION_PROPOSAL_STATES, SESSION_PROPOSAL_TYPES,
    SESSION_REF_TYPES, SESSION_TELEMETRY_QUALITIES, SESSION_TURN_STATES, SessionIndexError,
    SESSION_HARD_GUARDS, SESSION_REUSE_REJECTIONS, SESSION_ROUTING_REASONS,
    SESSION_ROUTING_RULE_IDS, SESSION_BUDGET_RECOMMENDATIONS, SESSION_GRANT_DIMENSIONS,
    SESSION_PROPOSAL_COORDINATOR_TYPES, SESSION_PROPOSAL_REASONS
} from './sessionContracts.js';
export {TUI_ATTENTION_MAX_ITEMS, TUI_INSPECTOR_VIEW_IDS, TUI_SEARCH_LIMITS} from './tuiInspector.js';
export type {
    TuiAgentProjection, TuiAgentProjectionPage, TuiAttentionNavigatorState, TuiSearchLimits,
    TuiInspectorField, TuiInspectorPage, TuiInspectorQueryPort, TuiInspectorQueryRequest,
    TuiInspectorRow, TuiInspectorState, TuiInspectorViewDescriptor, TuiInspectorViewId,
    TuiSearchPage, TuiSearchPort, TuiSearchRequest, TuiSearchResult,
    TuiSearchScope
} from './tuiInspector.js';
export {TUI_ACTION_REASONS} from './tuiActions.js';
export type {
    ConfirmedTuiAction, TuiAcceptedActionPort, TuiActionExecutionContext,
    TuiActionIntent, TuiActionPreview, TuiActionResult
} from './tuiActions.js';
export type {TuiOverlayChoice, TuiOverlayIntent, TuiOverlayKind, TuiOverlayRequest, TuiOverlayTransition} from './tuiOverlay.js';
export {
    ATTACHMENT_LIMITS, ATTACHMENT_REASONS, AttachmentError, PRESENTATION_EVENT_TYPES, attachmentAcceptsTurns,
    orderAttentionItems, presentationEventPriority, turnStreamTransitionAllowed, validateDurableCheckpoint
} from './tuiAttachment.js';
export {PRESENTATION_EVENT_DETAIL_SCHEMA, validateBoundedUsage, validateEventDetail, validatePresentationEvent} from './attachmentDetailSchema.js';
export type {
    ActiveTurnOwner, AttachmentAttentionItem, AttachmentBinding, AttachmentJsonValue, AttachmentReason,
    AttachmentResult, AttachmentRole, AttachmentSessionPort, AttachmentState, AttachmentViewModel,
    BoundedTurnRequest, ConfirmationView, DurableCheckpoint, DurableTurnResult, InterruptedReplacement,
    DurableSessionIdentity, NormalizedTurnChunk, NotificationCheckpointPort, NotificationPage, NotificationUpdate, PresentationEventIdentity,
    PresentationEventType, ProvisionalUpdate, ProvisionalView, TurnAdmission, TurnStreamState,
    ValidatedPresentationEvent, ValidatedReplacement, ValidatedTurnResult
} from './tuiAttachment.js';
export type {
    CapsuleEvidenceRef, CapsuleProposalRef, CompactOptions, CompactPreview, CompactResult,
    OpenQuestionRecord, PinRecord, ProposalFilters, ProposalRecord, ReferenceCapsule,
    SessionBuildResult, SessionCapsuleOmission, SessionDecisionClass, SessionFilters,
    SessionIndexReason, SessionIndexRecord, SessionLifecycleState, SessionOrigin,
    SessionProposalState, SessionProposalType, SessionProvenance, SessionQueryPage, SessionRefType,
    SessionTelemetryQuality, SessionTurnState, SessionUpdateResult, TurnExcerpt, TurnFilters,
    TurnIndexRecord, TurnRefRecord,
    SessionClassRoute, SessionClassificationRequest, SessionEndpointCandidate,
    SessionEndpointEscalation, SessionHardGuard, SessionModelDecisionClass, SessionRequestForm,
    SessionReuseCandidate, SessionReuseRejection, SessionRouteRequest, SessionRouteSelection,
    SessionRoutingPlan, SessionRoutingReason, SessionRoutingRuleId, SessionTurnClassification,
    SessionBudgetAdmission, SessionBudgetCheck, SessionBudgetDebit, SessionBudgetLevel,
    SessionBudgetLimits, SessionBudgetRecommendation, SessionBudgetResult, SessionBudgetState,
    SessionGrant, SessionGrantAllowance, SessionGrantDimension, SessionGrantLedger,
    SessionGrantRequest, SessionGrantUsageConsumption, SessionReserveSplit,
    SessionProposalApplied, SessionProposalApplyResult, SessionProposalConfirmation,
    SessionProposalConfirmResult, SessionProposalConfirmed, SessionProposalDocument,
    SessionProposalEffectRecord, SessionProposalPreview, SessionProposalPreviewResult,
    SessionProposalReason, SessionProposalRecorded, SessionProposalRecordResult, SessionProposalRefused,
    SessionProposalPublication, SessionProposalPublicationIntent, SessionProposalRejected, SessionProposalRejectResult
} from './sessionContracts.js';
