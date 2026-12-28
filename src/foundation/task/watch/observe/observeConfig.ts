/**
 * The observer's settings, owned by the lane's `lane.config.env`.
 *
 * The observer is off unless `WATCH_OBSERVE="on"`, and its model layer is off
 * unless `WATCH_OBSERVE_MODEL` names a model. A setting that is present but
 * unusable is refused rather than replaced by its default.
 */
import {WORKER_EFFORTS, type WorkerEffort} from '../../../../contracts/workerRoutes.js';

export interface ObserveModelProfile {
    readonly model: string;
    readonly effort: WorkerEffort;
}

export interface ObserveConfig {
    /** Heartbeat passes between two observations of a batch in flight. */
    readonly everyPasses: number;
    /** Wait before each launch probe, in seconds. */
    readonly delaySec: number;
    readonly tailBytes: number;
    readonly model: ObserveModelProfile | null;
}

export class ObserveConfigError extends Error {
    constructor(key: string, expected: string) {
        super(`${key} in lane.config.env must be ${expected}.`);
        this.name = 'ObserveConfigError';
    }
}

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,127}$/u;
/** The model CLI has no `minimal` effort. */
const MODEL_EFFORTS = WORKER_EFFORTS.filter((effort) => effort !== 'minimal');

/** `null` when the lane did not enable the observer. */
export function parseObserveConfig(config: Readonly<Record<string, string>>): ObserveConfig | null {
    const enabled = config.WATCH_OBSERVE ?? 'off';
    if (enabled === 'off') return null;
    if (enabled !== 'on') throw new ObserveConfigError('WATCH_OBSERVE', '"on" or "off"');
    return Object.freeze({
        everyPasses: integer(config, 'WATCH_OBSERVE_EVERY', 2, 1, 96),
        delaySec: integer(config, 'WATCH_OBSERVE_DELAY_SEC', 20, 1, 120),
        tailBytes: integer(config, 'WATCH_OBSERVE_TAIL_BYTES', 4096, 256, 16_384),
        model: modelProfile(config)
    });
}

function modelProfile(config: Readonly<Record<string, string>>): ObserveModelProfile | null {
    const model = config.WATCH_OBSERVE_MODEL;
    if (model === undefined || model === '') return null;
    if (!MODEL.test(model)) throw new ObserveConfigError('WATCH_OBSERVE_MODEL', 'one model identifier');
    const requested = config.WATCH_OBSERVE_MODEL_EFFORT ?? 'low';
    const effort = MODEL_EFFORTS.find((candidate) => candidate === requested);
    if (effort === undefined) throw new ObserveConfigError('WATCH_OBSERVE_MODEL_EFFORT', `one of ${MODEL_EFFORTS.join(', ')}`);
    return {model, effort};
}

function integer(
    config: Readonly<Record<string, string>>, key: string, fallback: number, minimum: number, maximum: number
): number {
    const text = config[key];
    if (text === undefined) return fallback;
    const value = /^\d{1,6}$/u.test(text) ? Number(text) : Number.NaN;
    if (!(value >= minimum && value <= maximum)) throw new ObserveConfigError(key, `an integer from ${minimum} to ${maximum}`);
    return value;
}
