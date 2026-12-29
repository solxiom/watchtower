import type {CArgMap} from '@nirvana/base/cli/contracts';
import {createWatchtowerError} from '../../contracts/index.js';

/** The two forms of `wt worker` and the value flags each accepts. */
const FORMS = {
    'event append': ['workspace', 'lane', 'type', 'role', 'batch', 'session', 'commits'],
    'signal emit': ['workspace', 'lane', 'role', 'batch', 'session', 'reason', 'message', 'correlation']
} as const;
export type WorkerForm = keyof typeof FORMS;

const BOOLEAN = ['json', 'no-color'];

/** The pinned CLI collapses repeated positional values into one CArgMap entry. */
export function validateRawWorkerArguments(raw: readonly string[]): void {
    if (raw[0] !== 'worker') return;
    const positional = raw.filter(arg => !arg.startsWith('-'));
    const form = formOf(positional.slice(1));
    const flags = raw.filter(arg => arg.startsWith('--')).map(arg => arg.split('=', 1)[0]);
    if (new Set(flags).size !== flags.length) invalid(form);
}

const MESSAGE = '--message=';

/** The pinned argument parser cuts a value at its second `=`, so a message is encoded until its option is read. */
export function protectWorkerMessage(raw: string[]): string[] {
    if (raw[0] !== 'worker') return raw;
    return raw.map(arg => arg.startsWith(MESSAGE) ? MESSAGE + encodeURIComponent(arg.slice(MESSAGE.length)) : arg);
}

export function readWorkerMessage(value: string | undefined): string | undefined {
    return value === undefined ? undefined : decodeURIComponent(value);
}

export function workerForm(args: CArgMap): WorkerForm {
    const positional = [...args.entries()].filter(([key]) => !key.startsWith('--'));
    const form = formOf(positional.map(([key]) => key));
    if (positional.some(([key, value]) => value !== null || args.getOriginalIndexes(key).length !== 1)) invalid(form);
    return form;
}

export function parseWorkerArguments(args: CArgMap, form: WorkerForm) {
    const values: readonly string[] = FORMS[form];
    for (const [key, value] of args.entries()) {
        if (!key.startsWith('--')) continue;
        if (values.includes(key.slice(2)) && typeof value === 'string' && value.length > 0) continue;
        if (BOOLEAN.includes(key.slice(2)) && value === null) continue;
        invalid(form);
    }
    for (const flag of [...values, ...BOOLEAN]) if (args.getOriginalIndexes(`--${flag}`).length > 1) invalid(form);
    const get = (flag: string) => args.getFlag(flag, true) ?? undefined;
    return {
        get, workspace: get('workspace'), lane: get('lane'),
        json: args.hasFlag('json', true), noColor: args.hasFlag('no-color', true)
    };
}

function formOf(words: readonly string[]): WorkerForm {
    const form = (Object.keys(FORMS) as WorkerForm[]).find(candidate => candidate === words.join(' '));
    return form ?? invalid('event append or signal emit');
}

function invalid(form: string): never {
    throw createWatchtowerError('ERR_INVALID_ARGUMENT', {operation: `parse worker ${form}`, target: `worker ${form}`,
        remediation: `Use the documented ${form} arguments once each.`});
}
