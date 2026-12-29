import type {CArgMap} from '@nirvana/base/cli/contracts';
import {createWatchtowerError} from '../../contracts/index.js';
import {isDispatchEdgeId} from '../../contracts/watchDispatchEdges.js';

const VALUE_FLAGS = ['--workspace', '--lane', '--initiative'];
const BOOLEAN_FLAGS = ['--no-color'];
const GUARD_WORDS = ['guard', 'ack'];

export interface WatchCommandOptions {
    readonly workspace?: string;
    readonly lane?: string;
    readonly initiative?: string;
    readonly noColor: boolean;
    /** Set by `wt watch guard ack --edge=<id>`: release this dispatch edge instead of attaching. */
    readonly acknowledgeEdge?: string;
}

/** `docs/spec/v1-contracts.md` line 447 — `watch` is a foreground attachment and rejects `--json`. */
export function parseWatchCommandOptions(args: CArgMap): WatchCommandOptions {
    const guard = args.has('guard');
    for (const [key, value] of args.entries()) {
        if (key === 'watch' && value === null) continue;
        if (guard && GUARD_WORDS.includes(key) && value === null) continue;
        if (guard && key === '--edge') continue;
        if (key === '--json') invalidJson();
        if (VALUE_FLAGS.includes(key)) { if (typeof value !== 'string' || value.length === 0) invalid(key); continue; }
        if (BOOLEAN_FLAGS.includes(key)) { if (value !== null) invalid(key); continue; }
        invalid(key);
    }
    for (const flag of [...VALUE_FLAGS, ...BOOLEAN_FLAGS, '--edge', ...GUARD_WORDS]) if (args.getAll(flag).length > 1) invalid(flag);
    return {
        ...optional(args, 'workspace', 'workspace'),
        ...optional(args, 'lane', 'lane'),
        ...optional(args, 'initiative', 'initiative'),
        noColor: args.hasFlag('no-color', true),
        ...(guard ? {acknowledgeEdge: guardedEdge(args)} : {})
    };
}

function guardedEdge(args: CArgMap): string {
    const edge = args.getFlag('edge', true);
    if (!args.has('ack')) invalid('watch guard');
    if (edge === null || !isDispatchEdgeId(edge)) invalid('--edge');
    return edge;
}

function optional(args: CArgMap, name: string, field: 'workspace' | 'lane' | 'initiative'): object {
    const value = args.getFlag(name, true);
    return value === null ? {} : {[field]: value};
}

function invalid(target: string): never {
    throw createWatchtowerError('ERR_INVALID_ARGUMENT', {
        operation: 'parse watch command', target,
        remediation: 'Use only documented watch arguments and supply every option at most once.'
    });
}

function invalidJson(): never {
    throw createWatchtowerError('ERR_INVALID_ARGUMENT', {
        operation: 'parse watch command', target: '--json',
        remediation: 'wt watch is a foreground attachment and does not support --json; use status or events for durable JSON views.'
    });
}
