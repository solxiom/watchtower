// Public surface of the watch preflight/attachment capsule.
export {WatchPreflight} from './WatchPreflight.js';
export type {WatchPreflightOptions, WatchPreflightQuery, WatchPreflightResult} from './WatchPreflight.js';
export {WatchAttachment} from './WatchAttachment.js';
export type {WatchAttachmentOptions, WatchAttachmentOutcome, WatchMechanics, WatchSink} from './WatchAttachment.js';
export {WatchMechanicalLoop} from './WatchMechanicalLoop.js';
export type {WatchMechanicalLoopOptions} from './WatchMechanicalLoop.js';
export {createWatchMechanicalLoop} from './watchMechanicalComposition.js';
export type {WatchMechanicalCycle, WatchTickReport} from './watchMechanicalContracts.js';
export {WatchHeartbeat} from './WatchHeartbeat.js';
export {
    renderWatchHeartbeatFileContent,
    renderWatchHeartbeatStdoutLine,
    WATCH_HEARTBEAT_INTERVAL_SEC,
    WATCH_HEARTBEAT_RELATIVE_PATH
} from './watchHeartbeatContracts.js';
export type {
    WatchHeartbeatClock,
    WatchHeartbeatStartOptions,
    WatchHeartbeatTimer,
    WatchHeartbeatWriter
} from './watchHeartbeatContracts.js';
export {
    createNodeWatchHeartbeatWriter,
    defaultNodeWatchHeartbeatWriterDeps,
    nodeWatchHeartbeatWriter
} from './nodeWatchHeartbeatWriter.js';
export type {NodeWatchHeartbeatWriterDeps} from './nodeWatchHeartbeatWriter.js';
export {createNodeWatchSignalSource, nodeEventLoopKeepAlive, nodeWatchSignalSource} from './watchProcessSignals.js';
export type {WatchEventLoopKeepAlive, WatchSignalSource, WatchTerminationSignal} from './watchProcessSignals.js';
export {DispatchAuthorizationService} from './authorize/DispatchAuthorizationService.js';
export type {DispatchCommandRequest} from './authorize/DispatchAuthorizationService.js';
export {MAX_EXPIRY_HOURS} from './authorize/dispatchAuthorizationContracts.js';
export type {AttestedEndpoint, DispatchAuthorizeReason} from './authorize/dispatchAuthorizationContracts.js';
export {WatchDispatchRefusal} from './dispatch/watchDispatchContracts.js';
export type {WatchDispatchReason} from './dispatch/watchDispatchContracts.js';

export {LaneAdvanceService} from './advance/index.js';
export type {LaneAdvanceRequest} from './advance/index.js';
export {WatchGuardService} from './guard/WatchGuardService.js';
export type {GuardAckResult} from './guard/WatchGuardService.js';
