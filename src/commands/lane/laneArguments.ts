import type {CArgMap} from '@nirvana/base/cli/contracts';
import {createWatchtowerError} from '../../contracts/index.js';
import type {LaneAdvanceRequest} from '../../foundation/task/index.js';

export interface LaneAdvanceOptions {
    readonly request: LaneAdvanceRequest;
    readonly workspace?: string;
    readonly lane?: string;
    readonly json: boolean;
    readonly noColor: boolean;
}

const FORMS = ['pause', 'resume', 'status', 'dry-run'] as const;
type Form = typeof FORMS[number];
const REASON = '--reason=';
const MAX_REASON = 300;

/** The pinned argument parser cuts a value at its second `=`, so a reason is encoded until its option is read. */
export function protectPauseReason(raw: string[]): string[] {
    if (raw[0] !== 'lane') return raw;
    return raw.map((arg) => arg.startsWith(REASON) ? REASON + encodeURIComponent(arg.slice(REASON.length)) : arg);
}

export function parseLaneAdvanceOptions(args: CArgMap): LaneAdvanceOptions {
    const words = [...args.entries()].filter(([key]) => !key.startsWith('--'));
    const form = FORMS.find((candidate) => words.map(([key]) => key).join(' ') === `advance ${candidate}`);
    if (form === undefined || words.some(([key, value]) => value !== null || args.getOriginalIndexes(key).length !== 1)) return invalid('lane subject');
    const values = ['--workspace', '--lane', ...form === 'pause' ? ['--reason'] : []];
    for (const [key, value] of args.entries()) {
        if (!key.startsWith('--')) continue;
        const known = values.includes(key) ? typeof value === 'string' && value.length > 0 : ['--json', '--no-color'].includes(key) && value === null;
        if (!known || args.getAll(key).length > 1) invalid(key);
    }
    const [workspace, lane] = ['--workspace', '--lane'].map((flag) => args.getFlag(flag, true) ?? undefined);
    return {request: requestFor(form, args), workspace, lane, json: args.hasFlag('--json', true), noColor: args.hasFlag('--no-color', true)};
}

function requestFor(form: Form, args: CArgMap): LaneAdvanceRequest {
    if (form !== 'pause') return {form};
    const reason = decodeURIComponent(args.getFlag('--reason', true) ?? '').trim();
    if (reason.length === 0 || reason.length > MAX_REASON || /\p{Cc}/u.test(reason)) invalid('--reason');
    return {form, reason};
}

function invalid(target: string): never {
    throw createWatchtowerError('ERR_INVALID_ARGUMENT', {
        operation: 'parse lane advance options', target,
        remediation: 'Use lane advance pause --reason=<text>, resume, status, or dry-run, with every option at most once.'
    });
}
