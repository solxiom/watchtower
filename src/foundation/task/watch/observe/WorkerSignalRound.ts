/**
 * Answers the signals of agents that stopped, at the start of an observed pass.
 *
 * A signal is settled in the journal only after its observation is recorded, so a
 * watcher that dies in between answers it again instead of losing it. One that was
 * answered but could not be settled is not answered twice by this attachment. An
 * observation that did not reach the disk settles nothing: the signal stays pending.
 * A look takes seconds, so the settings are read again after it: an observer that was
 * turned off meanwhile records, tells, and settles nothing.
 */
import type {WorkerAgentSignalRecordV1} from '../../../../contracts/workerSignals.js';
import type {WatchObserverConfig} from '../../../parsing/index.js';
import type {WatchSink} from '../WatchAttachment.js';
import type {Look, ObservationRecorder} from './ObservationRecorder.js';
import type {ObserverAutomation} from './ObserverAutomation.js';
import type {OutcomeObligations} from './OutcomeObligations.js';
import {noticeFinding} from './observeFinding.js';
import type {ObservedPass, WatchObservation} from './watchObserveContracts.js';
import {overdueFinding, signalFinding} from './workerSignalFinding.js';
import type {WorkerSignalLooks} from './WorkerSignalLooks.js';

export interface WorkerSignalRoundOptions {
    /** The two things the observer may do with the signal journal. */
    readonly inbox: {
        pending(): readonly WorkerAgentSignalRecordV1[];
        /** Maps each answered signal to its observation. */
        settle(answered: ReadonlyMap<string, string>): Promise<void>;
    };
    readonly looks: Pick<WorkerSignalLooks, 'take'>;
    readonly obligations: Pick<OutcomeObligations, 'owes' | 'overdue' | 'warned' | 'isSaved'>;
    readonly recorder: Pick<ObservationRecorder, 'record' | 'recordDurably'>;
    readonly automation: Pick<ObserverAutomation, 'signalled' | 'openOutbox'>;
}

export interface SignalRoundRequest {
    readonly sink: WatchSink;
    readonly config: WatchObserverConfig;
    /** The settings as they are now; `null` once the observer is off or stops. */
    readonly live: () => WatchObserverConfig | null;
    readonly pass: ObservedPass;
    readonly cancellation: AbortSignal;
}

const MAX_SIGNALS = 8;
const REMINDERS_UNSAVED = noticeFinding('unknown', ['OBSERVE_REMINDERS_UNSAVED'],
    'The count of missing outcomes could not be written, so a restart may repeat a reminder. Every pass tries again.');

export class WorkerSignalRound {
    /** Answered signals the journal does not show as settled yet. */
    private readonly answered = new Map<string, string>();
    /** What the operator was told although it could not be settled. */
    private readonly told = new Set<string>();
    private failing = false;
    private unsaved = false;

    constructor(private readonly options: WorkerSignalRoundOptions) {}

    async run(request: SignalRoundRequest): Promise<readonly WatchObservation[]> {
        const {inbox, recorder} = this.options;
        const records: WatchObservation[] = [];
        try {
            this.options.automation.openOutbox(request.config);
            await this.remind(request, records);
            for (const signal of inbox.pending().filter(({signalId}) => !this.answered.has(signalId)).slice(0, MAX_SIGNALS)) {
                if (!await this.answer(request, signal, records)) break;
            }
            if (this.answered.size > 0) await inbox.settle(this.answered);
            this.answered.clear();
            this.failing = false;
        } catch {
            if (this.failing || request.cancellation.aborted) return records;
            this.failing = true;
            const finding = noticeFinding('unknown', ['OBSERVE_SIGNALS_UNAVAILABLE'], 'The worker signal journal could not be read or updated.');
            records.push(recorder.record(request.sink, 'worker-signal', null, {finding, layer: 'rules', evidence: null}));
        }
        return records;
    }

    /** `false` when the observer was turned off, so that this signal and all later ones stay pending. */
    private async answer(request: SignalRoundRequest, signal: WorkerAgentSignalRecordV1, records: WatchObservation[]): Promise<boolean> {
        const {looks, obligations} = this.options;
        const {live, pass, cancellation} = request;
        const before = live();
        if (before === null) return false;
        const {seen, tmux, evidence} = await looks.take(signal, {config: before, passAt: pass.at, inFlight: pass.inFlight ?? [], cancellation});
        const config = live();
        if (config === null) return false;
        const finding = signalFinding(signal, seen, obligations.owes(signal) === true);
        const look: Look = {finding, layer: 'rules', evidence, signal: {record: signal, tmux}};
        this.answered.set(signal.signalId, (await this.tell(request, config, signal.signalId, signal, look, records)).observationId);
        return true;
    }

    /** One reminder per announcement, repeated until it is durable. */
    private async remind(request: SignalRoundRequest, records: WatchObservation[]): Promise<void> {
        const {obligations, recorder} = this.options;
        for (const signal of obligations.overdue(request.config.signalEscalateAfter)) {
            const config = request.live();
            if (config === null) return;
            const look: Look = {finding: overdueFinding(signal), layer: 'rules', evidence: null, signal: {record: signal, tmux: null}};
            await this.tell(request, config, `overdue:${signal.signalId}`, signal, look, records);
            obligations.warned(signal);
        }
        const news = !obligations.isSaved() && !this.unsaved;
        this.unsaved = !obligations.isSaved();
        if (news) records.push(recorder.record(request.sink, 'worker-signal', null, {finding: REMINDERS_UNSAVED, layer: 'rules', evidence: null}));
    }

    /** Throws while the observation is not durable. The operator is told once, whatever happens to the rest. */
    private async tell(
        {sink}: SignalRoundRequest, config: WatchObserverConfig, key: string, signal: WorkerAgentSignalRecordV1, look: Look, records: WatchObservation[]
    ): Promise<WatchObservation> {
        const {recorder, automation} = this.options;
        const {record, durable} = recorder.recordDurably(sink, 'worker-signal', signal.batchId ?? null, look);
        records.push(record);
        if (!this.told.has(key)) {
            this.told.add(key);
            await automation.signalled(sink, config, record, look.evidence);
        }
        if (!durable) throw new Error('The observation of a signal was not written.');
        this.told.delete(key);
        return record;
    }
}
