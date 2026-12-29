/**
 * The observer over a real lane directory: real routes, journals, edges, reports,
 * and state file. tmux, the model, the escalation boundary, and time are
 * substituted, so no spec waits, launches, or reaches a paid agent.
 */
import {appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {ObserverAgentSession} from '../../../../src/foundation/runtime/index.js';
import {foldDispatchEdges, DISPATCH_EDGES_PATH, type DispatchEdge} from '../../../../src/contracts/watchDispatchEdges.js';
import {parseWatchObserverConfig} from '../../../../src/foundation/parsing/index.js';
import {appendEffectPhase} from '../../../../src/foundation/effect/effectJournal.js';
import {nodeEffectFileSystem, readEffectJournal} from '../../../../src/foundation/effect/index.js';
import {DispatchEdgeLedger} from '../../../../src/foundation/task/watch/guard/DispatchEdgeLedger.js';
import {readBatchGovernance} from '../../../../src/foundation/task/watch/guard/batchGovernance.js';
import {downstreamTarget} from '../../../../src/foundation/task/watch/guard/downstreamTarget.js';
import {appendLaneLine} from '../../../../src/foundation/task/watch/laneReportFile.js';
import {AdvanceRemarks} from '../../../../src/foundation/task/watch/observe/AdvanceRemarks.js';
import {AttentionNotifier} from '../../../../src/foundation/task/watch/observe/AttentionNotifier.js';
import {BatchLooks} from '../../../../src/foundation/task/watch/observe/BatchLooks.js';
import {ObservationRecorder} from '../../../../src/foundation/task/watch/observe/ObservationRecorder.js';
import {ObserveEvidenceReader} from '../../../../src/foundation/task/watch/observe/ObserveEvidenceReader.js';
import {ObserveModelReader} from '../../../../src/foundation/task/watch/observe/ObserveModelReader.js';
import {ObserverAgent} from '../../../../src/foundation/task/watch/observe/ObserverAgent.js';
import {ObserverAutomation} from '../../../../src/foundation/task/watch/observe/ObserverAutomation.js';
import {appendObservation} from '../../../../src/foundation/task/watch/observe/observeJournal.js';
import {SignalOutbox, signalLine} from '../../../../src/foundation/task/watch/observe/SignalOutbox.js';
import {OutcomeObligations} from '../../../../src/foundation/task/watch/observe/OutcomeObligations.js';
import {outcomeReminderStore, signalOutboxStore, writeObserverState} from '../../../../src/foundation/task/watch/observe/observerStateFile.js';
import {WATCH_ATTENTION_PATH, type EscalationOutcome, type WatchAttention} from '../../../../src/foundation/task/watch/observe/watchAttentionContracts.js';
import {WatchLaneObserver} from '../../../../src/foundation/task/watch/observe/WatchLaneObserver.js';
import type {WatchObservation} from '../../../../src/foundation/task/watch/observe/watchObserveContracts.js';
import {WorkerSignalLooks} from '../../../../src/foundation/task/watch/observe/WorkerSignalLooks.js';
import {WorkerSignalRound} from '../../../../src/foundation/task/watch/observe/WorkerSignalRound.js';
import {WorkerSignalInbox} from '../../../../src/foundation/lane/index.js';
import {readLaunchedHandoff, recordLaunchedHandoff} from '../../../../src/foundation/task/watch/review/reviewLaunchState.js';
import {LANE_ID, NOW, durableEvent, makeLaneDir, planFor} from '../../coordinatorQueue/support/queueFixtures.js';

export const SESSION = 'msp-batch-MSP-01';
export const REVIEW_SESSION = 'msp-review-MSP-01-reviewer';
export const AGENT_SESSION = 'msp-observe-demo-kavan';
export const WORKING = '• Working (3s • esc to interrupt)';
export const ANSWER = JSON.stringify({
    verdict: 'attention', codes: ['MODEL_PICKER'], summary: 'A picker is open.', recommendedOperatorSteps: ['Pick one.']
});

export class ObservedLane {
    readonly laneDir = makeLaneDir();
    readonly lines: string[] = [];
    readonly pauses: number[] = [];
    readonly questions: string[] = [];
    readonly escalations: string[] = [];
    readonly started: string[] = [];
    readonly sent: string[] = [];
    settings: Record<string, string> = {WATCH_OBSERVE: 'on'};
    panes: string[] = [WORKING];
    sessions: readonly string[] | null = [SESSION];
    answer: string | null = ANSWER;
    escalation: EscalationOutcome = {status: 'refused', reason: 'COORDINATOR_MUTATION_AUTHORIZATION_UNAVAILABLE'};
    /** Whether the observer agent's input is free; a draft or a dialog blocks it. */
    agentReady = true;
    /** How long a card its window can show. */
    room = 1_200;
    /** Takes the place of the scripted session below. */
    terminal: ObserverAgentSession | null = null;
    /** The file that counts missing outcomes refuses every write. */
    remindersFail = false;
    /** The observation journal refuses every line. */
    appendFails = false;
    startWorks = true;
    stale = false;
    private minutes = 0;
    private sequence = 0;

    readonly clock = {now: (): Date => new Date(Date.parse(NOW) + this.minutes * 60_000)};

    private gate: Promise<void> = Promise.resolve();
    release: () => void = () => undefined;

    /** Every tmux listing waits until `release`. */
    hold(): void { this.gate = new Promise((resolve) => { this.release = resolve; }); }

    advance(minutes: number): void { this.minutes += minutes; }

    write(path: string, content: string): void {
        mkdirSync(dirname(join(this.laneDir, path)), {recursive: true});
        writeFileSync(join(this.laneDir, path), content, {mode: 0o600});
    }

    readText(path: string): string { return readFileSync(join(this.laneDir, path), 'utf8'); }

    route(model: string): void {
        for (const [path, osUser] of [['worker-routes', 'worker'], ['reviewer-routes', 'reviewer']]) {
            this.write(`coordinator/${path}.json`, JSON.stringify({schemaVersion: 1, routes: [{
                batchId: 'MSP-01', endpointId: 'ep', osUser, cliAdapterId: 'codex-cli', model, effort: 'medium'
            }]}));
        }
    }

    /** Journals a verified launch through the accepted effect writer. */
    launched(key = 'launch-1'): void {
        for (const phase of ['prepared', 'attempted', 'verified'] as const) {
            const {nextSequence} = readEffectJournal(this.laneDir, nodeEffectFileSystem);
            appendEffectPhase(this.laneDir, {...planFor(key, key), effect: 'dispatch-batch', targetIds: ['MSP-01']}, phase, phase, nextSequence,
                {files: nodeEffectFileSystem, clock: this.clock, ids: {nextEventId: () => `effect-${nextSequence}`}});
        }
    }

    worker(role: 'implementer' | 'reviewer', type: string, session = role === 'reviewer' ? REVIEW_SESSION : SESSION): string {
        const event = durableEvent(this.sequence++, type, {at: this.clock.now().toISOString(), payload: {role, batch: 'MSP-01', session}});
        mkdirSync(join(this.laneDir, 'state'), {recursive: true});
        appendFileSync(join(this.laneDir, 'state', 'worker-events.jsonl'), `${JSON.stringify(event)}\n`);
        return event.eventId;
    }

    /** What the review-launch stage records after it started a reviewer. */
    reviewerLaunched(handoffEventId: string, session = REVIEW_SESSION): void {
        recordLaunchedHandoff(this.laneDir, 'MSP-01', handoffEventId, session);
    }

    inbox(): WorkerSignalInbox { return new WorkerSignalInbox(this.laneDir, this.clock); }

    looks(): BatchLooks {
        const {laneDir} = this;
        return new BatchLooks({
            evidence: new ObserveEvidenceReader({
                laneDir, laneId: LANE_ID, laneSlug: 'demo', tmuxPrefix: () => 'msp', governance: this.governance, ...this.tmux(),
                edge: (batchId, role, causationId) => this.ledger().find(batchId, role, causationId)
            }),
            model: new ObserveModelReader({ask: async ({input}) => { this.questions.push(input); return this.answer; }}),
            clock: this.clock, pause: async (milliseconds) => { this.pauses.push(milliseconds); }
        });
    }

    private obligations(): OutcomeObligations {
        return new OutcomeObligations({settled: () => this.inbox().settled(), governance: this.governance, store: {
            ...outcomeReminderStore(this.laneDir), save: (reminders) => {
                if (this.remindersFail) throw new Error('disk full');
                outcomeReminderStore(this.laneDir).save(reminders);
            }
        }});
    }

    automation(obligations = this.obligations()): ObserverAutomation {
        const {laneDir, clock} = this;
        let id = 0;
        return new ObserverAutomation({
            laneSlug: 'demo', ledger: this.ledger(), clock, queueDepth: () => 0,
            writeState: (state) => { writeObserverState(laneDir, state); },
            notifier: new AttentionNotifier({
                append: (record) => { appendLaneLine(laneDir, WATCH_ATTENTION_PATH, record); }, clock,
                ids: {nextAttentionId: () => `att-${++id}`},
                escalate: async (reason) => { this.escalations.push(reason); return this.escalation; }
            }),
            agent: new ObserverAgent({clock, ...this.tmux(), terminal: this.terminal ?? {
                start: async ({session, state}) => {
                    this.started.push(state);
                    if (this.startWorks) this.sessions = [...this.sessions ?? [], session];
                    return this.startWorks;
                },
                room: async () => this.agentReady ? this.room : 0,
                send: async (_address, line, permitted) => {
                    if (!this.agentReady) return 'refused';
                    if (!permitted()) return 'withdrawn';
                    this.sent.push(line);
                    return 'submitted';
                }
            }}),
            outbox: new SignalOutbox(signalOutboxStore(laneDir, () => this.inbox().settled())),
            unrecorded: () => obligations.unrecorded().map(signalLine),
            agentTarget: ({agent, model}) => agent && model !== null ? {session: AGENT_SESSION, osUser: 'kavan', model} : null
        });
    }

    observer(): WatchLaneObserver {
        let id = 0;
        const looks = this.looks();
        const obligations = this.obligations();
        const automation = this.automation(obligations);
        const recorder = new ObservationRecorder({
            laneId: LANE_ID, append: (observation) => {
                if (this.appendFails) throw new Error('disk full');
                appendObservation(this.laneDir, observation);
            },
            clock: this.clock, ids: {nextObservationId: () => `obs-${++id}`}
        });
        return new WatchLaneObserver({
            config: () => parseWatchObserverConfig(this.settings), looks, automation, recorder,
            signals: new WorkerSignalRound({
                inbox: this.inbox(), recorder, automation, obligations,
                looks: new WorkerSignalLooks({batches: looks, ...this.tmux()})
            }),
            advances: new AdvanceRemarks({laneSlug: 'demo', recorder, automation}),
            watcherStale: () => this.stale
        });
    }

    observations(): readonly WatchObservation[] {
        return this.printed<WatchObservation>('WATCH_OBSERVE ');
    }

    attention(): readonly WatchAttention[] {
        return this.printed<WatchAttention>('WATCH_OPERATOR_ATTENTION ');
    }

    edges(): readonly DispatchEdge[] {
        const path = join(this.laneDir, DISPATCH_EDGES_PATH);
        return existsSync(path) ? foldDispatchEdges(readFileSync(path, 'utf8')) : [];
    }

    private readonly governance = (batchId: string) => readBatchGovernance(this.laneDir, LANE_ID, batchId);

    private ledger(): DispatchEdgeLedger {
        return new DispatchEdgeLedger({
            laneDir: this.laneDir, laneId: LANE_ID, clock: this.clock, governance: this.governance,
            target: (role, batchId, causationId) => downstreamTarget(this.laneDir, 'msp', role, batchId, causationId),
            reviewedHandoff: (batchId) => readLaunchedHandoff(this.laneDir, batchId)
        });
    }

    private tmux() {
        return {
            sessions: {listSessionNames: async () => { await this.gate; if (this.sessions === null) throw new Error('no server'); return this.sessions; }},
            panes: {captureVisiblePane: async () => this.panes.length > 1 ? this.panes.shift()! : this.panes[0]}
        };
    }

    private printed<T>(prefix: string): readonly T[] {
        return this.lines.filter((line) => line.startsWith(prefix)).map((line) => JSON.parse(line.slice(prefix.length)) as T);
    }
}

export const settled = async (): Promise<void> => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};
