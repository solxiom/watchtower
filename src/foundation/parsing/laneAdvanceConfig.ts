/**
 * The settings of lane auto-advance, owned by the lane's `lane.config.env`
 * (`docs/spec/v1.md` §11.4, "Lane auto-advance"). An unusable value is refused
 * rather than replaced by its default, because a default here could start work.
 */
export const PACK_DRIFT_POLICIES = ['block', 'attention', 'ignore'] as const;
export type PackDriftPolicy = typeof PACK_DRIFT_POLICIES[number];

export interface LaneAdvanceConfig {
    readonly enabled: boolean;
    readonly authorize: boolean;
    readonly routes: boolean;
    readonly dispatch: boolean;
    readonly packDrift: PackDriftPolicy;
}

export class LaneAdvanceConfigError extends Error {
    constructor(key: string, expected: string) {
        super(`${key} in lane.config.env must be ${expected}.`);
        this.name = 'LaneAdvanceConfigError';
    }
}

type Config = Readonly<Record<string, string>>;
const SWITCH = ['on', 'off'] as const;

export function parseLaneAdvanceConfig(config: Config): LaneAdvanceConfig {
    if (config.WATCH_LANE_AUTO_CLOSE_WORKERS !== undefined && config.WATCH_LANE_AUTO_CLOSE_WORKERS !== 'off') {
        throw new LaneAdvanceConfigError('WATCH_LANE_AUTO_CLOSE_WORKERS', '"off": no runtime task may end a worker session');
    }
    return Object.freeze({
        enabled: isOn(config, 'WATCH_LANE_AUTO_ADVANCE', 'off'),
        authorize: isOn(config, 'WATCH_LANE_AUTO_AUTHORIZE', 'on'),
        routes: isOn(config, 'WATCH_LANE_AUTO_ROUTES', 'on'),
        dispatch: isOn(config, 'WATCH_LANE_AUTO_DISPATCH', 'on'),
        packDrift: oneOf(config, 'WATCH_LANE_PACK_DRIFT_POLICY', PACK_DRIFT_POLICIES, 'attention')
    });
}

/** Separate, because it applies to every lane. An unusable value keeps the safe default. */
export function publishesWithoutPrompt(config: Config): boolean {
    return config.WATCH_LANE_PUBLISH_NON_INTERACTIVE !== 'off';
}

function isOn(config: Config, key: string, fallback: 'on' | 'off'): boolean {
    return oneOf(config, key, SWITCH, fallback) === 'on';
}

function oneOf<T extends string>(config: Config, key: string, allowed: readonly T[], fallback: T): T {
    const text = config[key];
    if (text === undefined) return fallback;
    const value = allowed.find((candidate) => candidate === text);
    if (value === undefined) throw new LaneAdvanceConfigError(key, `one of ${allowed.join(', ')}`);
    return value;
}
