/**
 * The lane observer's settings, owned by the lane's `lane.config.env`
 * (`docs/spec/v1.md` §11.4).
 *
 * `WATCH_OBSERVER_*` is canonical. The `WATCH_OBSERVE_*` names of the first
 * observer release are aliases, and a pair that disagrees is refused. A setting
 * that is present but unusable is refused rather than replaced by its default.
 */
import {
    WATCH_OBSERVER_ADAPTERS, type WatchObserverAdapter, type WatchObserverModelProfile
} from '../../contracts/watchObserver.js';
import {WORKER_EFFORTS} from '../../contracts/workerRoutes.js';

export const WATCH_OBSERVER_NOTIFY_MODES = ['off', 'log', 'escalate', 'both'] as const;
export type WatchObserverNotify = typeof WATCH_OBSERVER_NOTIFY_MODES[number];

export interface WatchObserverConfig {
    /** Heartbeat passes between two observations of a batch in flight. */
    readonly everyPasses: number;
    /** Wait before each launch probe, in seconds. */
    readonly delaySec: number;
    readonly tailBytes: number;
    readonly model: WatchObserverModelProfile | null;
    /** Keep an attachable observer agent in tmux. Never true without a model. */
    readonly agent: boolean;
    /** `null` means the watching account. */
    readonly osUser: string | null;
    /** How long a blocker or an unreviewed handoff may wait before it needs attention. */
    readonly graceMin: number;
    readonly notify: WatchObserverNotify;
    readonly reviewRetry: boolean;
    readonly sessionAlert: boolean;
    /** Passes an announced outcome may stay unrecorded before it needs attention. */
    readonly signalEscalateAfter: number;
}

export class WatchObserverConfigError extends Error {
    constructor(key: string, expected: string) {
        super(`${key} in lane.config.env must be ${expected}.`);
        this.name = 'WatchObserverConfigError';
    }
}

type Config = Readonly<Record<string, string>>;

const CANONICAL = 'WATCH_OBSERVER';
const LEGACY = 'WATCH_OBSERVE';
const LEGACY_SUFFIXES: ReadonlySet<string> = new Set(['', '_EVERY', '_DELAY_SEC', '_TAIL_BYTES', '_MODEL', '_MODEL_EFFORT']);
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,127}$/u;
const PROVIDER_MODEL = /^[^/]+\/[^/].*$/u;
const OS_USER = /^[a-z_][a-z0-9_-]{0,31}$/u;
/** No observer CLI has a `minimal` effort. */
const MODEL_EFFORTS = WORKER_EFFORTS.filter((effort) => effort !== 'minimal');

/** `null` when the lane did not enable the observer. */
export function parseWatchObserverConfig(config: Config): WatchObserverConfig | null {
    if (!toggle(config, '', false)) return null;
    const relaunch = '_REMEDY_IMPLEMENTER_RELAUNCH';
    if (toggle(config, relaunch, false)) {
        throw new WatchObserverConfigError(CANONICAL + relaunch, '"off": the watcher does not relaunch an implementer');
    }
    const model = modelProfile(config);
    const agent = toggle(config, '_AGENT', model !== null);
    if (agent && model === null) throw new WatchObserverConfigError(`${CANONICAL}_AGENT`, '"off" unless WATCH_OBSERVER_MODEL names a model');
    return Object.freeze({
        everyPasses: integer(config, '_EVERY', 2, 1, 96),
        delaySec: integer(config, '_DELAY_SEC', 20, 1, 120),
        tailBytes: integer(config, '_TAIL_BYTES', 4096, 256, 16_384),
        model, agent, osUser: account(config),
        graceMin: integer(config, '_BLOCKED_GRACE_MIN', 30, 0, 10_080),
        notify: oneOf(config, '_NOTIFY', WATCH_OBSERVER_NOTIFY_MODES, 'log'),
        reviewRetry: toggle(config, '_REMEDY_REVIEW_RETRY', false),
        sessionAlert: toggle(config, '_REMEDY_SESSION_ALERT', true),
        signalEscalateAfter: integer(config, '_SIGNAL_ESCALATE_AFTER', 2, 1, 96)
    });
}

function modelProfile(config: Config): WatchObserverModelProfile | null {
    const {key, text: model} = setting(config, '_MODEL');
    if (model === undefined || model === '') return null;
    if (!MODEL.test(model)) throw new WatchObserverConfigError(key, 'one model identifier');
    const adapter = cliAdapter(config);
    if (adapter === 'opencode-cli' && !PROVIDER_MODEL.test(model)) {
        throw new WatchObserverConfigError(key, 'provider/model for the opencode-cli adapter');
    }
    return {adapter, model, effort: oneOf(config, '_MODEL_EFFORT', MODEL_EFFORTS, 'low')};
}

/** Worker routes call the same CLI `claude-cli`, so that name is accepted too. */
function cliAdapter(config: Config): WatchObserverAdapter {
    return setting(config, '_CLI_ADAPTER').text === 'claude-cli' ? 'claude'
        : oneOf(config, '_CLI_ADAPTER', WATCH_OBSERVER_ADAPTERS, 'claude');
}

function account(config: Config): string | null {
    const {key, text} = setting(config, '_OS_USER');
    if (text === undefined || text === '') return null;
    if (!OS_USER.test(text) || text === 'root') throw new WatchObserverConfigError(key, 'one account name other than root');
    return text;
}

/** The value and the name it was given under, so a refusal names what the operator wrote. */
function setting(config: Config, suffix: string): {readonly key: string; readonly text: string | undefined} {
    const key = CANONICAL + suffix;
    const alias = LEGACY + suffix;
    const text = config[key];
    const legacy = LEGACY_SUFFIXES.has(suffix) ? config[alias] : undefined;
    if (text !== undefined && legacy !== undefined && text !== legacy) {
        throw new WatchObserverConfigError(key, `equal to its alias ${alias}, or the alias must be removed`);
    }
    return text === undefined && legacy !== undefined ? {key: alias, text: legacy} : {key, text};
}

function toggle(config: Config, suffix: string, fallback: boolean): boolean {
    return oneOf(config, suffix, ['on', 'off'] as const, fallback ? 'on' : 'off') === 'on';
}

function oneOf<T extends string>(config: Config, suffix: string, allowed: readonly T[], fallback: T): T {
    const {key, text} = setting(config, suffix);
    if (text === undefined) return fallback;
    const value = allowed.find((candidate) => candidate === text);
    if (value === undefined) throw new WatchObserverConfigError(key, `one of ${allowed.join(', ')}`);
    return value;
}

function integer(config: Config, suffix: string, fallback: number, minimum: number, maximum: number): number {
    const {key, text} = setting(config, suffix);
    if (text === undefined) return fallback;
    const value = /^\d{1,6}$/u.test(text) ? Number(text) : Number.NaN;
    if (!(value >= minimum && value <= maximum)) throw new WatchObserverConfigError(key, `an integer from ${minimum} to ${maximum}`);
    return value;
}
