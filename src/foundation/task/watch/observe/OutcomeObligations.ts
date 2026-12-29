/**
 * Announced outcomes that the lane's journals still lack.
 *
 * What is owed is derived on every pass from the signal journal and the worker
 * events, so nothing an agent says later hides it and no restart loses it. Only how
 * long it has been owed, and whether a person was told, is kept in a file. Losing that
 * file repeats a reminder.
 */
import type {WorkerAgentSignalRecordV1} from '../../../../contracts/workerSignals.js';
import type {BatchGovernance} from '../guard/batchGovernance.js';
import {announcesOutcome, owesOutcome} from './workerSignalFinding.js';

export interface OutcomeReminder {
    readonly signalId: string;
    /** The role and batch that owe the outcome. */
    readonly subject: string;
    readonly passes: number;
    readonly warned: boolean;
}

export interface OutcomeReminderStore {
    load(): readonly OutcomeReminder[];
    save(reminders: readonly OutcomeReminder[]): void;
}

export interface OutcomeObligationsOptions {
    /** Every signal that was answered, oldest first. */
    readonly settled: () => readonly WorkerAgentSignalRecordV1[];
    readonly governance: (batchId: string) => BatchGovernance;
    readonly store: OutcomeReminderStore;
}

export class OutcomeObligations {
    private reminders: readonly OutcomeReminder[] | null = null;
    private unsaved = false;
    private owing: readonly WorkerAgentSignalRecordV1[] = [];

    constructor(private readonly options: OutcomeObligationsOptions) {}

    /** `null` when the lane's journals cannot be read, which proves nothing either way. */
    owes(signal: WorkerAgentSignalRecordV1): boolean | null {
        if (signal.batchId === undefined || !announcesOutcome(signal)) return false;
        try {
            return owesOutcome(signal, this.options.governance(signal.batchId));
        } catch {
            return null;
        }
    }

    /** Counts one pass and returns the announcements that nobody was told about after `patience` passes. */
    overdue(patience: number): readonly WorkerAgentSignalRecordV1[] {
        const before = this.remembered();
        const next: OutcomeReminder[] = [];
        const due: WorkerAgentSignalRecordV1[] = [];
        const owing: WorkerAgentSignalRecordV1[] = [];
        for (const signal of this.newestAnnouncements()) {
            const owes = this.owes(signal);
            if (owes === false) continue;
            const reminder = continued(signal, before);
            const counted = owes === null || reminder.warned ? reminder : {...reminder, passes: reminder.passes + 1};
            next.push(counted);
            owing.push(signal);
            if (owes === true && !counted.warned && counted.passes >= patience) due.push(signal);
        }
        this.owing = owing;
        this.remember(next);
        return due;
    }

    /** What a person was told about and is still missing, as of the last pass. */
    unrecorded(): readonly WorkerAgentSignalRecordV1[] {
        return this.owing.filter(({signalId}) => this.remembered().some((reminder) => reminder.signalId === signalId && reminder.warned));
    }

    /** Whether the disk has what this attachment knows. Every pass tries again. */
    isSaved(): boolean {
        return !this.unsaved;
    }

    warned(signal: WorkerAgentSignalRecordV1): void {
        this.remember(this.remembered().map((reminder) => reminder.signalId === signal.signalId ? {...reminder, warned: true} : reminder));
    }

    /** Of several announcements of one role about one batch, the last one stands for all. */
    private newestAnnouncements(): readonly WorkerAgentSignalRecordV1[] {
        const announced = this.options.settled().filter((signal) => signal.batchId !== undefined && announcesOutcome(signal));
        return [...new Map(announced.map((signal) => [subjectOf(signal), signal])).values()];
    }

    private remembered(): readonly OutcomeReminder[] {
        if (this.reminders === null) {
            try { this.reminders = this.options.store.load(); } catch { this.reminders = []; }
        }
        return this.reminders;
    }

    /** A file that cannot be written costs a restart its count, not this attachment. It is written again on the next pass. */
    private remember(next: readonly OutcomeReminder[]): void {
        this.unsaved ||= JSON.stringify(next) !== JSON.stringify(this.reminders);
        this.reminders = next;
        if (!this.unsaved) return;
        try {
            this.options.store.save(next);
            this.unsaved = false;
        } catch { /* `isSaved` says so. */ }
    }
}

/** Announcing again does not start the wait again, unless a person was told in between. */
function continued(signal: WorkerAgentSignalRecordV1, before: readonly OutcomeReminder[]): OutcomeReminder {
    const subject = subjectOf(signal);
    const own = before.find(({signalId}) => signalId === signal.signalId);
    const earlier = before.find((reminder) => reminder.subject === subject && !reminder.warned);
    return own ?? {signalId: signal.signalId, subject, passes: earlier?.passes ?? 0, warned: false};
}

function subjectOf({role, batchId}: WorkerAgentSignalRecordV1): string {
    return JSON.stringify([role, batchId]);
}
