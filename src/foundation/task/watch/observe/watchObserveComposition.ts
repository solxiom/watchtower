/** Production wiring of the lane observer from an already validated preflight result. */
import {randomUUID} from 'node:crypto';
import {userInfo} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import type {LaneRuntimeBaseEnvironment} from '../../../../contracts/taskRuntime.js';
import {WATCH_OBSERVER_STATE_FRESH_MS, watchObserverSessionName} from '../../../../contracts/watchObserver.js';
import {WorkerSignalInbox} from '../../../lane/workerSignals/index.js';
import {NirvanaTmuxObserver} from '../../../observation/index.js';
import {parseWatchObserverConfig, type WatchObserverConfig} from '../../../parsing/index.js';
import {ContainedLaneReadFileStore, LaneConfigProjectionReader} from '../../../read/index.js';
import {ObserverAgentSession, ObserverModelEndpoint, TmuxPaneReader} from '../../../runtime/index.js';
import {DispatchEdgeLedger} from '../guard/DispatchEdgeLedger.js';
import {readBatchGovernance} from '../guard/batchGovernance.js';
import {downstreamTarget} from '../guard/downstreamTarget.js';
import {appendLaneLine} from '../laneReportFile.js';
import {readLaunchedHandoff} from '../review/reviewLaunchState.js';
import {WATCH_HEARTBEAT_RELATIVE_PATH} from '../watchHeartbeatContracts.js';
import type {WatchPreflightResult} from '../WatchPreflight.js';
import {AdvanceRemarks} from './AdvanceRemarks.js';
import {AttentionNotifier, type AttentionNotifierOptions} from './AttentionNotifier.js';
import {BatchLooks} from './BatchLooks.js';
import {ObservationRecorder} from './ObservationRecorder.js';
import {ObserveEvidenceReader} from './ObserveEvidenceReader.js';
import {ObserveModelReader} from './ObserveModelReader.js';
import {ObserverAgent, type ObserverAgentTarget} from './ObserverAgent.js';
import {ObserverAutomation} from './ObserverAutomation.js';
import {appendObservation} from './observeJournal.js';
import {readQueueDepth} from './observeQueueDepth.js';
import {OutcomeObligations} from './OutcomeObligations.js';
import {outcomeReminderStore, signalOutboxStore, writeObserverState} from './observerStateFile.js';
import {SignalOutbox, signalLine} from './SignalOutbox.js';
import {WATCH_ATTENTION_PATH} from './watchAttentionContracts.js';
import {WatchLaneObserver} from './WatchLaneObserver.js';
import {WorkerSignalLooks} from './WorkerSignalLooks.js';
import {WorkerSignalRound} from './WorkerSignalRound.js';

const clock = {now: () => new Date()};

export function createWatchLaneObserver(
    {lane}: WatchPreflightResult, {path, home}: LaneRuntimeBaseEnvironment, escalate: AttentionNotifierOptions['escalate']
): WatchLaneObserver {
    const {laneDir, laneId, slug, controlHome} = lane;
    const laneConfig = () => new LaneConfigProjectionReader().read(laneDir, controlHome, lane.manifest).config;
    const tmuxPrefix = () => laneConfig().TMUX_PREFIX;
    const sessions = new NirvanaTmuxObserver({cwd: laneDir, path});
    const panes = new TmuxPaneReader({cwd: laneDir, path});
    const governance = (batchId: string) => readBatchGovernance(laneDir, laneId, batchId);
    const ledger = new DispatchEdgeLedger({
        laneDir, laneId, clock, governance,
        target: (role, batchId, causationId) => downstreamTarget(laneDir, tmuxPrefix(), role, batchId, causationId),
        reviewedHandoff: (batchId) => readLaunchedHandoff(laneDir, batchId)
    });
    const looks = new BatchLooks({
        evidence: new ObserveEvidenceReader({
            laneDir, laneId, laneSlug: slug, tmuxPrefix, governance, sessions, panes,
            edge: (batchId, role, causationId) => ledger.find(batchId, role, causationId)
        }),
        model: new ObserveModelReader(new ObserverModelEndpoint({cwd: laneDir, path, home})), clock,
        pause: async (milliseconds, signal) => { await delay(milliseconds, undefined, {signal}).catch(() => undefined); }
    });
    const recorder = new ObservationRecorder({
        laneId, append: (observation) => { appendObservation(laneDir, observation); },
        clock, ids: {nextObservationId: () => randomUUID()}
    });
    const inbox = new WorkerSignalInbox(laneDir, clock);
    const obligations = new OutcomeObligations({settled: () => inbox.settled(), governance, store: outcomeReminderStore(laneDir)});
    const automation = new ObserverAutomation({
        laneSlug: slug, ledger, clock, writeState: (state) => { writeObserverState(laneDir, state); },
        notifier: createNotifier(laneDir, escalate),
        agent: new ObserverAgent({clock, sessions, terminal: new ObserverAgentSession({cwd: controlHome, path, home})}),
        outbox: new SignalOutbox(signalOutboxStore(laneDir, () => inbox.settled())),
        unrecorded: () => obligations.unrecorded().map(signalLine),
        agentTarget: (config) => agentTarget(config, tmuxPrefix(), slug),
        queueDepth: () => readQueueDepth(laneDir, laneId)
    });
    const signals = new WorkerSignalRound({
        inbox, recorder, automation, obligations,
        looks: new WorkerSignalLooks({batches: looks, sessions, panes})
    });
    return new WatchLaneObserver({
        config: () => parseWatchObserverConfig(laneConfig()), looks, recorder, automation, signals,
        advances: new AdvanceRemarks({laneSlug: slug, recorder, automation}),
        watcherStale: () => isHeartbeatStale(laneDir, clock.now())
    });
}

function createNotifier(laneDir: string, escalate: AttentionNotifierOptions['escalate']): AttentionNotifier {
    return new AttentionNotifier({
        append: (record) => { appendLaneLine(laneDir, WATCH_ATTENTION_PATH, record); },
        escalate, clock, ids: {nextAttentionId: () => randomUUID()}
    });
}

function agentTarget({agent, model, osUser}: WatchObserverConfig, tmuxPrefix: string, slug: string): ObserverAgentTarget | null {
    if (!agent || model === null) return null;
    const account = osUser ?? userInfo().username;
    return {session: watchObserverSessionName(tmuxPrefix, slug, account), osUser: account, model};
}

/** A heartbeat that is missing or unreadable is not proof of a stopped watcher. */
function isHeartbeatStale(laneDir: string, now: Date): boolean {
    const text = new ContainedLaneReadFileStore().readOptional(laneDir, WATCH_HEARTBEAT_RELATIVE_PATH, 256);
    return text !== undefined && now.getTime() - Date.parse(text.trim()) > WATCH_OBSERVER_STATE_FRESH_MS;
}
