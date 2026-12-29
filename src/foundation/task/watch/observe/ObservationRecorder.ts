/** Stamps one finding as a record, reports it durably, and then prints it. */
import type {WatchSink} from '../WatchAttachment.js';
import type {WorkerAgentSignalRecordV1} from '../../../../contracts/workerSignals.js';
import type {BatchEvidence, SessionEvidence} from './batchEvidence.js';
import {
    renderWatchObservation, type ObservedSignal, type ObserveFinding, type ObserveTrigger, type WatchObservation
} from './watchObserveContracts.js';

export interface ObservationRecorderOptions {
    readonly laneId: string;
    readonly append: (observation: WatchObservation) => void;
    readonly clock: {now(): Date};
    readonly ids: {nextObservationId(): string};
}

export interface Look {
    readonly finding: ObserveFinding;
    readonly layer: WatchObservation['layer'];
    readonly evidence: BatchEvidence | null;
    /** The signal that caused the look; its session is the one that was looked at. */
    readonly signal?: {readonly record: WorkerAgentSignalRecordV1; readonly tmux: SessionEvidence | null};
}

export interface RecordedObservation {
    readonly record: WatchObservation;
    readonly durable: boolean;
}

export class ObservationRecorder {
    constructor(private readonly options: ObservationRecorderOptions) {}

    record(sink: WatchSink, trigger: ObserveTrigger, batchId: string | null, look: Look): WatchObservation {
        return this.recordDurably(sink, trigger, batchId, look).record;
    }

    /** `durable: false` means the record exists only on the terminal, so nothing may be settled with it. */
    recordDurably(sink: WatchSink, trigger: ObserveTrigger, batchId: string | null, look: Look): RecordedObservation {
        const written = this.append(this.stamp(trigger, batchId, look));
        sink.write(renderWatchObservation(written.record));
        return written;
    }

    private stamp(trigger: ObserveTrigger, batchId: string | null, {finding, layer, evidence, signal}: Look): WatchObservation {
        const {laneId, clock, ids} = this.options;
        const tmux = signal === undefined ? evidence?.tmux : signal.tmux;
        return {
            schemaVersion: 1, observationId: ids.nextObservationId(), laneId, at: clock.now().toISOString(),
            trigger, batchId, session: signal?.record.session ?? evidence?.session ?? null,
            dispatchEdgeId: evidence?.edge?.edgeId ?? null, verdict: finding.verdict, codes: finding.codes,
            route: evidence?.route.state === 'routed' ? evidence.route.route : null, layer, summary: finding.summary,
            recommendedOperatorSteps: finding.recommendedOperatorSteps,
            ...signal === undefined ? {} : {workerSignal: signalRef(signal.record)},
            evidenceRefs: {pane: tmux?.state === 'captured' ? tmux.pane.ref : null}
        };
    }

    /** A report that cannot be written still reaches the terminal, and says so. */
    private append(record: WatchObservation): RecordedObservation {
        try {
            this.options.append(record);
            return {record, durable: true};
        } catch {
            return {record: {...record, codes: [...record.codes, 'OBSERVE_JOURNAL_FAILED']}, durable: false};
        }
    }
}

/** The agent's message is quoted in the summary only. */
function signalRef({signalId, sequence, emittedAt, role, reason}: WorkerAgentSignalRecordV1): ObservedSignal {
    return {signalId, sequence, emittedAt, role, reason};
}
