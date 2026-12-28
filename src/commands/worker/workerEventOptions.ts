import type {CArgMap} from '@nirvana/base/cli/contracts';
import {createWatchtowerError} from '../../contracts/index.js';

const VALUE = ['workspace', 'lane', 'type', 'role', 'batch', 'session', 'commits'];
const BOOLEAN = ['json', 'no-color'];

/** The pinned CLI collapses repeated positional values into one CArgMap entry. */
export function validateRawWorkerEventArguments(raw: readonly string[]): void {
    if (raw[0] !== 'worker') return;
    const positional = raw.filter(arg => !arg.startsWith('-'));
    if (positional.length !== 3 || positional[1] !== 'event' || positional[2] !== 'append') invalid();
    const flags = raw.filter(arg => arg.startsWith('--')).map(arg => arg.split('=', 1)[0]);
    if (new Set(flags).size !== flags.length) invalid();
}

export function parseWorkerEventOptions(args: CArgMap) {
    const positional = [...args.entries()].filter(([key]) => !key.startsWith('--'));
    if (positional.length !== 2 || positional[0][0] !== 'event' || positional[1][0] !== 'append'
        || positional.some(([key, value]) => value !== null || args.getOriginalIndexes(key).length !== 1)) invalid();
    for (const [key, value] of args.entries()) {
        if (!key.startsWith('--')) continue;
        if (VALUE.includes(key.slice(2)) && typeof value === 'string' && value.length > 0) continue;
        if (BOOLEAN.includes(key.slice(2)) && value === null) continue;
        invalid();
    }
    for (const flag of [...VALUE, ...BOOLEAN]) if (args.getOriginalIndexes(`--${flag}`).length > 1) invalid();
    const get = (flag: string) => args.getFlag(flag, true);
    return {
        workspace: get('workspace') ?? undefined, lane: get('lane') ?? undefined,
        json: args.hasFlag('json', true), noColor: args.hasFlag('no-color', true),
        event: {type: get('type'), role: get('role'), batch: get('batch'), session: get('session'), commits: get('commits') ?? undefined}
    };
}

function invalid(): never {
    throw createWatchtowerError('ERR_INVALID_ARGUMENT', {operation: 'parse worker event append', target: 'worker event append',
        remediation: 'Use the documented event append arguments once each.'});
}
