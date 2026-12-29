/** Stamps one finding as a record, reports it durably, and then prints it. */
import type {WatchSink} from '../WatchAttachment.js';
import type {BatchEvidence} from './batchEvidence.js';
import {
    renderWatchObservation, type ObserveFinding, type ObserveTrigger, type WatchObservation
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
}

export class ObservationRecorder {
    constructor(private readonly options: ObservationRecorderOptions) {}

    record(sink: WatchSink, trigger: ObserveTrigger, batchId: string | null, look: Look): WatchObservation {
        const written = this.append(this.stamp(trigger, batchId, look));
        sink.write(renderWatchObservation(written));
        return written;
    }

    private stamp(trigger: ObserveTrigger, batchId: string | null, {finding, layer, evidence}: Look): WatchObservation {
        const {laneId, clock, ids} = this.options;
        return {
            schemaVersion: 1, observationId: ids.nextObservationId(), laneId, at: clock.now().toISOString(),
            trigger, batchId, session: evidence?.session ?? null,
            dispatchEdgeId: evidence?.edge?.edgeId ?? null, verdict: finding.verdict, codes: finding.codes,
            route: evidence?.route.state === 'routed' ? evidence.route.route : null, layer, summary: finding.summary,
            recommendedOperatorSteps: finding.recommendedOperatorSteps,
            evidenceRefs: {pane: evidence?.tmux.state === 'captured' ? evidence.tmux.pane.ref : null}
        };
    }

    /** A report that cannot be written still reaches the terminal, and says so. */
    private append(record: WatchObservation): WatchObservation {
        try {
            this.options.append(record);
            return record;
        } catch {
            return {...record, codes: [...record.codes, 'OBSERVE_JOURNAL_FAILED']};
        }
    }
}
