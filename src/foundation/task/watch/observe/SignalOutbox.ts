/**
 * What the observer agent has still to be told about workers that stopped.
 *
 * The signal journal keeps every answered signal in order, so one number says which of
 * them a card has delivered: the sequence of the last one. Nothing is copied and nothing
 * is dropped, however many wait. A file that is missing although signals were answered, or
 * that cannot be true, proves no delivery: then all of them are told again, card by card.
 */
import type {WorkerAgentSignalRecordV1, WorkerSignalReason, WorkerSignalRole} from '../../../../contracts/workerSignals.js';

export interface SignalLine {
    readonly signalId: string;
    readonly role: WorkerSignalRole;
    readonly reason: WorkerSignalReason;
    readonly batchId: string | null;
    readonly session: string;
}

export interface SignalOutboxStore {
    /** The sequence of the last delivered signal, `NOTHING_DELIVERED`, or `null` when the file is absent. Throws when it is damaged. */
    load(): number | null;
    save(through: number): void;
    /** Every signal that was answered or repeated by an answered one, oldest first. */
    settled(): readonly WorkerAgentSignalRecordV1[];
}

export const NOTHING_DELIVERED = -1;

export class SignalOutbox {
    private through: number | null = null;
    private rebuilt = false;

    constructor(private readonly store: SignalOutboxStore) {}

    /** Must succeed before a signal is settled: from then on a missing file means a loss. */
    open(): number {
        return this.through ??= this.load();
    }

    /** Oldest first. */
    waiting(): readonly SignalLine[] {
        const through = this.open();
        return this.answered().filter(({sequence}) => sequence > through).map(signalLine);
    }

    /** Takes the oldest of the waiting signals, as a card holds them. */
    delivered(lines: readonly SignalLine[]): void {
        const last = this.answered().find(({signalId}) => signalId === lines.at(-1)?.signalId);
        if (last !== undefined) this.advance(last.sequence);
    }

    /** For a lane that keeps no agent: nobody waits for what was answered so far. */
    withdraw(): void {
        const last = this.lastAnswered();
        this.through ??= this.stored();
        if (this.through !== null || last > NOTHING_DELIVERED) this.advance(last);
    }

    /** Whether deliveries had to be forgotten since the last call. */
    takeRebuilt(): boolean {
        const {rebuilt} = this;
        this.rebuilt = false;
        return rebuilt;
    }

    private load(): number {
        const last = this.lastAnswered();
        const stored = this.stored();
        if (stored !== null && stored <= last) return stored;
        this.store.save(NOTHING_DELIVERED);
        this.rebuilt = last > NOTHING_DELIVERED;
        return NOTHING_DELIVERED;
    }

    private stored(): number | null {
        try { return this.store.load(); } catch { return null; }
    }

    private lastAnswered(): number {
        return this.answered().at(-1)?.sequence ?? NOTHING_DELIVERED;
    }

    /** A repeated signal is told once, as the newest of its kind. */
    private answered(): readonly WorkerAgentSignalRecordV1[] {
        return this.store.settled().filter(({status}) => status === 'drained');
    }

    private advance(through: number): void {
        if (through === this.through) return;
        this.store.save(through);
        this.through = through;
    }
}

export function signalLine({signalId, role, reason, batchId, session}: WorkerAgentSignalRecordV1): SignalLine {
    return {signalId, role, reason, batchId: batchId ?? null, session};
}
