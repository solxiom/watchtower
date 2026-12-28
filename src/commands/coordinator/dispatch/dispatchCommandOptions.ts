import {resolve} from 'node:path';
import type {CArgMap} from '@nirvana/base/cli/contracts';
import {createWatchtowerError} from '../../../contracts/index.js';
import {MAX_EXPIRY_HOURS, type AttestedEndpoint, type DispatchCommandRequest} from '../../../foundation/task/index.js';

/**
 * Argument parsing for `wt coordinator dispatch …` (`docs/spec/v1.md` §11.4).
 *
 * The writing forms demand exactly one of `--dry-run` and `--apply`. Sibling
 * commands apply by default, but what this one writes lets a later `wt watch`
 * start a paid agent unattended, so the operator says so each time.
 */
export interface DispatchCommandOptions {
    readonly request: DispatchCommandRequest;
    readonly workspace?: string;
    readonly lane?: string;
    readonly initiative?: string;
    readonly json: boolean;
    readonly noColor: boolean;
}

type DispatchForm = DispatchCommandRequest['form'];

const COMMON_FLAGS = ['--workspace', '--lane', '--initiative', '--json', '--no-color'] as const;
const BOOLEAN_FLAGS: readonly string[] = ['--dry-run', '--apply', '--json', '--no-color'];
const FORM_FLAGS: Readonly<Record<DispatchForm, readonly string[]>> = Object.freeze({
    subjects: [],
    authorize: ['--batch', '--endpoints', '--index-acceptance', '--projection-acceptance', '--routes', '--expires-in', '--dry-run', '--apply'],
    routes: ['--routes', '--dry-run', '--apply']
});
const DEFAULT_EXPIRY_HOURS = 24;
const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

export function isDispatchAction(positional: readonly string[]): boolean {
    return positional[0] === 'coordinator' && positional[1] === 'dispatch';
}

export function parseDispatchOptions(args: CArgMap, positional: readonly string[], cwd: string): DispatchCommandOptions {
    const form = positional[2];
    if (positional.length !== 3 || !isForm(form)) invalid('coordinator dispatch subject');
    checkFlags(args, [...COMMON_FLAGS, ...FORM_FLAGS[form]]);
    const [workspace, lane, initiative] = ['--workspace', '--lane', '--initiative'].map((flag) => args.getFlag(flag, true));
    return {
        request: requestFor(form, args, cwd),
        ...(workspace === null ? {} : {workspace}), ...(lane === null ? {} : {lane}), ...(initiative === null ? {} : {initiative}),
        json: args.hasFlag('--json', true), noColor: args.hasFlag('--no-color', true)
    };
}

function requestFor(form: DispatchForm, args: CArgMap, cwd: string): DispatchCommandRequest {
    if (form === 'subjects') return {form};
    const apply = args.hasFlag('--apply', true);
    if (apply === args.hasFlag('--dry-run', true)) invalid('exactly one of --dry-run and --apply');
    if (form === 'routes') return {form, request: {routesPath: resolve(cwd, required(args, '--routes')), apply}};
    const batchId = required(args, '--batch');
    if (!IDENTITY.test(batchId)) invalid('--batch');
    const routes = args.getFlag('--routes', true);
    return {form, request: {
        batchId, endpoints: endpoints(required(args, '--endpoints')), apply, expiresInHours: expiry(args.getFlag('--expires-in', true)),
        acceptance: {
            index: resolve(cwd, required(args, '--index-acceptance')), projection: resolve(cwd, required(args, '--projection-acceptance'))
        },
        ...(routes === null ? {} : {routesPath: resolve(cwd, routes)})
    }};
}

function checkFlags(args: CArgMap, admitted: readonly string[]): void {
    for (const [key, value] of args.entries()) {
        if (!key.startsWith('--')) continue;
        if (!admitted.includes(key) || args.getAll(key).length > 1) invalid(key);
        if (BOOLEAN_FLAGS.includes(key) ? value !== null : typeof value !== 'string' || value.length === 0) invalid(key);
    }
}

function endpoints(value: string): readonly AttestedEndpoint[] {
    const parsed = value.split(',').map((entry) => {
        const [endpointId, capacityPoolId, ...rest] = entry.split(':');
        if (rest.length > 0 || !IDENTITY.test(endpointId) || !IDENTITY.test(capacityPoolId ?? '')) invalid('--endpoints');
        return {endpointId, capacityPoolId};
    });
    if (new Set(parsed.map(({endpointId}) => endpointId)).size !== parsed.length) invalid('--endpoints');
    return parsed;
}

function expiry(value: string | null): number {
    if (value === null) return DEFAULT_EXPIRY_HOURS;
    const hours = /^[1-9]\d{0,2}$/u.test(value) ? Number(value) : 0;
    if (hours < 1 || hours > MAX_EXPIRY_HOURS) invalid('--expires-in');
    return hours;
}

function required(args: CArgMap, flag: string): string {
    return args.getFlag(flag, true) ?? invalid(flag);
}

function isForm(value: string | undefined): value is DispatchForm {
    return value !== undefined && Object.hasOwn(FORM_FLAGS, value);
}

function invalid(target: string): never {
    throw createWatchtowerError('ERR_INVALID_ARGUMENT', {
        operation: 'parse coordinator dispatch options', target,
        remediation: 'Use dispatch subjects, authorize, or routes with their documented options, and choose --dry-run or --apply to write.'
    });
}
