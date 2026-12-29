/**
 * The observer's small state files: the one `wt status` reads, how far its agent
 * was told about signals, and the reminders of announced outcomes. Each has a closed grammar.
 */
import {WATCH_OBSERVER_STATE_PATH, type WatchObserverState} from '../../../../contracts/watchObserver.js';
import {nodeEffectFileSystem} from '../../../effect/index.js';
import {buildLaneFilePath} from '../../../paths/index.js';
import {hasDuplicateJsonObjectKey} from '../../../schemaComposition/index.js';
import {replaceLaneFile} from '../replaceLaneFile.js';
import type {OutcomeReminder, OutcomeReminderStore} from './OutcomeObligations.js';
import {NOTHING_DELIVERED, type SignalOutboxStore} from './SignalOutbox.js';

const OUTBOX_PATH = 'state/watch-observer-outbox.json';
const REMINDERS_PATH = 'state/watch-observer-reminders.json';
const MAX_BYTES = 256 * 1024;
const REMINDER_KEYS = ['signalId', 'subject', 'passes', 'warned'];
const MAX_NAME = 256;

export function writeObserverState(laneDir: string, state: WatchObserverState): void {
    replaceLaneFile(laneDir, WATCH_OBSERVER_STATE_PATH, state);
}

export function signalOutboxStore(laneDir: string, settled: SignalOutboxStore['settled']): SignalOutboxStore {
    return {
        load: () => {
            const through = readMember(laneDir, OUTBOX_PATH, 'through');
            if (through === null || isSequence(through)) return through;
            throw damaged(OUTBOX_PATH);
        },
        save: (through) => { replaceLaneFile(laneDir, OUTBOX_PATH, {schemaVersion: 1, through}); },
        settled
    };
}

export function outcomeReminderStore(laneDir: string): OutcomeReminderStore {
    return {
        load: () => {
            const reminders = readMember(laneDir, REMINDERS_PATH, 'reminders') ?? [];
            if (Array.isArray(reminders) && reminders.every(isReminder)) return reminders;
            throw damaged(REMINDERS_PATH);
        },
        save: (reminders) => { replaceLaneFile(laneDir, REMINDERS_PATH, {schemaVersion: 1, reminders}); }
    };
}

/** `null` when the file is absent. */
function readMember(laneDir: string, path: string, member: string): unknown {
    const read = nodeEffectFileSystem.readText(buildLaneFilePath(laneDir, path), MAX_BYTES);
    if (read.kind === 'missing') return null;
    const value: unknown = read.kind !== 'text' || hasDuplicateJsonObjectKey(read.text) ? null : JSON.parse(read.text);
    if (!hasExactly(value, ['schemaVersion', member]) || value.schemaVersion !== 1 || value[member] === null) throw damaged(path);
    return value[member];
}

function damaged(path: string): Error {
    return new Error(`${path} does not match its closed contract.`);
}

function isSequence(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= NOTHING_DELIVERED;
}

function isReminder(value: unknown): value is OutcomeReminder {
    return hasExactly(value, REMINDER_KEYS) && isName(value.signalId) && isName(value.subject)
        && Number.isSafeInteger(value.passes) && (value.passes as number) >= 0 && typeof value.warned === 'boolean';
}

function hasExactly(value: unknown, keys: readonly string[]): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isName(value: unknown): value is string {
    return typeof value === 'string' && value !== '' && value.length <= MAX_NAME && !/\p{Cc}/u.test(value);
}
