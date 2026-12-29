/** The observer's settings: canonical names, first-release aliases, and closed values. */
import {parseWatchObserverConfig as parse} from '../../src/foundation/parsing/index.js';

const ON = {WATCH_OBSERVER: 'on'};

describe('watch observer settings', () => {
    it('is off unless enabled, and alone enables no model and no agent', () => {
        expect(parse({})).toBeNull();
        expect(parse({WATCH_OBSERVER: 'off', WATCH_OBSERVER_EVERY: 'junk'})).toBeNull();
        expect(parse(ON)).toEqual({
            everyPasses: 2, delaySec: 20, tailBytes: 4096, model: null, agent: false, osUser: null, graceMin: 30, notify: 'log',
            reviewRetry: false, sessionAlert: true, signalEscalateAfter: 2
        });
    });

    it('selects adapter, model, and effort, and keeps an agent once a model is named', () => {
        const chosen = parse({...ON, WATCH_OBSERVER_MODEL: 'gpt-x', WATCH_OBSERVER_CLI_ADAPTER: 'codex-cli', WATCH_OBSERVER_MODEL_EFFORT: 'medium'});
        expect(chosen?.model).toEqual({adapter: 'codex-cli', model: 'gpt-x', effort: 'medium'});
        expect(chosen?.agent).toBeTrue();
        expect(parse({...ON, WATCH_OBSERVER_MODEL: 'm', WATCH_OBSERVER_AGENT: 'off'})?.agent).toBeFalse();
        expect(parse({...ON, WATCH_OBSERVER_MODEL: 'm', WATCH_OBSERVER_CLI_ADAPTER: 'claude-cli'})?.model?.adapter).toBe('claude');
    });

    it('reads the first release names, and refuses a pair that disagrees', () => {
        const legacy = parse({WATCH_OBSERVE: 'on', WATCH_OBSERVE_MODEL: 'cheap-1', WATCH_OBSERVE_EVERY: '3'});
        expect([legacy?.model, legacy?.everyPasses]).toEqual([{adapter: 'claude', model: 'cheap-1', effort: 'low'}, 3]);
        expect(parse({...ON, WATCH_OBSERVE: 'on', WATCH_OBSERVER_EVERY: '3', WATCH_OBSERVE_EVERY: '3'})?.everyPasses).toBe(3);
        expect(() => parse({...ON, WATCH_OBSERVE: 'off'})).toThrowError(/^WATCH_OBSERVER in .*alias WATCH_OBSERVE,/u);
        expect(() => parse({...ON, WATCH_OBSERVER_MODEL: 'a', WATCH_OBSERVE_MODEL: 'b'})).toThrowError(/WATCH_OBSERVE_MODEL/u);
    });

    it('refuses an unusable value and names the key the operator wrote', () => {
        const refused: ReadonlyArray<readonly [string, string]> = [
            ['WATCH_OBSERVER_EVERY', '0'], ['WATCH_OBSERVER_SIGNAL_ESCALATE_AFTER', '0'], ['WATCH_OBSERVE_DELAY_SEC', '1.5'], ['WATCH_OBSERVER_TAIL_BYTES', '999999'],
            ['WATCH_OBSERVER_MODEL', '--flag'], ['WATCH_OBSERVER_OS_USER', 'root'], ['WATCH_OBSERVER_NOTIFY', 'email'],
            ['WATCH_OBSERVER_AGENT', 'on'], ['WATCH_OBSERVER_BLOCKED_GRACE_MIN', '-1'], ['WATCH_OBSERVER_REMEDY_IMPLEMENTER_RELAUNCH', 'on']
        ];
        for (const [key, value] of refused) {
            expect(() => parse({...ON, [key]: value})).withContext(key).toThrowError(new RegExp(`^${key} in`, 'u'));
        }
        expect(() => parse({...ON, WATCH_OBSERVER_MODEL: 'm', WATCH_OBSERVER_MODEL_EFFORT: 'minimal'})).toThrowError(/MODEL_EFFORT/u);
        expect(() => parse({...ON, WATCH_OBSERVER_MODEL: 'm', WATCH_OBSERVER_CLI_ADAPTER: 'opencode-cli'})).toThrowError(/provider\/model/u);
    });
});
