/** The observer's pure parts: settings, pane bounds, the rule table, and the model answer's closed shape. */
import {evidenceBundle, parseModelFinding} from '../../../src/foundation/task/watch/observe/ObserveModelReader.js';
import {parseObserveConfig} from '../../../src/foundation/task/watch/observe/observeConfig.js';
import {isPlaceholderModel, type RouteEvidence} from '../../../src/foundation/task/watch/observe/observeRoute.js';
import {isUnsettled, judgeBatch, type BatchEvidence, type SessionEvidence} from '../../../src/foundation/task/watch/observe/observeRules.js';
import {paneTail} from '../../../src/foundation/task/watch/observe/paneEvidence.js';

const ROUTED: RouteEvidence = {state: 'routed', route: {model: 'gpt-5.6-luna', effort: 'medium'}};
const WORKING = '• Ran npm test\n• Working (12s • esc to interrupt)';
const pane = (text: string): SessionEvidence => ({state: 'captured', pane: paneTail(text, 4096)});

function judge(tmux: SessionEvidence, overrides: Partial<BatchEvidence> = {}) {
    return judgeBatch({
        laneSlug: 'demo', batchId: 'MSP-01', session: 'msp-batch-MSP-01', outcomeReported: false, route: ROUTED, tmux, ...overrides
    });
}

describe('observer settings', () => {
    it('is off unless enabled and has no model unless one is named', () => {
        expect(parseObserveConfig({})).toBeNull();
        expect(parseObserveConfig({WATCH_OBSERVE: 'off', WATCH_OBSERVE_EVERY: 'junk'})).toBeNull();
        expect(parseObserveConfig({WATCH_OBSERVE: 'on'})).toEqual({everyPasses: 2, delaySec: 20, tailBytes: 4096, model: null});
        expect(parseObserveConfig({WATCH_OBSERVE: 'on', WATCH_OBSERVE_MODEL: 'cheap-1'})?.model).toEqual({model: 'cheap-1', effort: 'low'});
    });

    it('refuses an unusable value and names its key', () => {
        const refused: ReadonlyArray<readonly [string, string]> = [
            ['WATCH_OBSERVE', 'yes'], ['WATCH_OBSERVE_EVERY', '0'], ['WATCH_OBSERVE_DELAY_SEC', '1.5'],
            ['WATCH_OBSERVE_TAIL_BYTES', '999999'], ['WATCH_OBSERVE_MODEL', '--flag']
        ];
        for (const [key, value] of refused) {
            expect(() => parseObserveConfig({WATCH_OBSERVE: 'on', [key]: value})).withContext(key).toThrowError(new RegExp(`^${key} in`, 'u'));
        }
        expect(() => parseObserveConfig({WATCH_OBSERVE: 'on', WATCH_OBSERVE_MODEL: 'm', WATCH_OBSERVE_MODEL_EFFORT: 'minimal'}))
            .toThrowError(/WATCH_OBSERVE_MODEL_EFFORT/u);
    });
});

describe('pane evidence', () => {
    it('keeps the end of the pane within the byte limit without splitting a character', () => {
        const tail = paneTail(`first\n${'é'.repeat(300)}`, 256);
        expect(Buffer.byteLength(tail.text)).toBeLessThanOrEqual(256);
        expect(tail.text).toMatch(/^é+$/u);
        expect(tail.ref.sha256).toMatch(/^[a-f0-9]{64}$/u);
    });

    it('redacts secrets and keeps the preview on one short line', () => {
        const tail = paneTail(`│ OPENAI_API_KEY=abc123 │\nAuthorization: Bearer xyz789\n\u0007sk-${'a'.repeat(40)} ${'w'.repeat(300)}\n\n`, 4096);
        for (const secret of ['abc123', 'xyz789', 'sk-aaaa']) expect(tail.text).not.toContain(secret);
        expect(tail.ref.lines).toBe(3);
        expect(tail.ref.lastLine.length).toBeLessThanOrEqual(120);
        expect(tail.ref.lastLine).toMatch(/^\[redacted\] w+$/u);
    });
});

describe('observer rules', () => {
    it('knows template models from real ones', () => {
        for (const model of ['configured-model', '', ' TODO ', '<model>']) expect(isPlaceholderModel(model)).withContext(model).toBeTrue();
        for (const model of ['gpt-5.6-luna', 'claude-haiku-5-5']) expect(isPlaceholderModel(model)).withContext(model).toBeFalse();
    });

    it('alarms on a placeholder or missing route whatever the pane shows', () => {
        const placeholder = judge(pane(WORKING), {route: {state: 'routed', route: {model: 'configured-model', effort: 'medium'}}});
        expect([placeholder.verdict, placeholder.codes]).toEqual(['attention', ['ROUTE_MODEL_PLACEHOLDER']]);
        expect(placeholder.recommendedOperatorSteps.join('\n')).toContain('tmux attach -t =msp-batch-MSP-01');
        expect(placeholder.recommendedOperatorSteps.join('\n')).toContain('wt coordinator dispatch routes --lane=demo');
        expect(judge(pane(WORKING), {route: {state: 'missing'}}).codes).toEqual(['ROUTE_MODEL_MISSING']);
        const invalid = judge(pane(WORKING), {route: {state: 'invalid'}});
        expect([invalid.verdict, invalid.codes]).toEqual(['unknown', ['ROUTE_DOCUMENT_INVALID']]);
    });

    it('alarms on a refused model, also when the terminal wrapped the message', () => {
        for (const text of [
            '■ {"detail":"The \'configured-model\' model is not supported when using Codex with a ChatGPT account."}',
            "The 'gpt-9' model is not\n   supported when using Codex", 'Error: the model gpt-5.6-nope does not exist',
            'There\'s an issue with the selected model (nope). It may not exist.'
        ]) {
            const finding = judge(pane(text));
            expect([finding.verdict, finding.codes]).withContext(text).toEqual(['attention', ['PANE_UNSUPPORTED_MODEL']]);
        }
    });

    it('does not alarm when an active worker merely shows the phrase', () => {
        const finding = judge(pane(`+ 'model is not supported'\n${WORKING}`));
        expect([finding.verdict, finding.codes]).toEqual(['unknown', ['PANE_UNSUPPORTED_MODEL']]);
        expect(judge(pane(`The data model is done. The file was not found.\n${WORKING}`)).verdict).toBe('ok');
    });

    it('never calls silence ok', () => {
        expect(judge(pane(WORKING))).toEqual(jasmine.objectContaining({verdict: 'ok', codes: [], recommendedOperatorSteps: []}));
        const idle = judge(pane('Select a model:\n 1. a\n 2. b')), blank = judge(pane(' \n\n'));
        expect([idle.verdict, idle.codes]).toEqual(['unknown', ['PANE_IDLE_AFTER_DISPATCH']]);
        expect([blank.verdict, blank.codes]).toEqual(['attention', ['PANE_IDLE_AFTER_DISPATCH']]);
        const unreadable = judge({state: 'unreadable'});
        expect([unreadable.verdict, unreadable.codes]).toEqual(['unknown', ['OBSERVE_CAPTURE_FAILED']]);
        expect([idle, blank, unreadable].every(isUnsettled)).toBeTrue();
    });

    it('expects a session only until the implementer records an outcome', () => {
        const absent = judge({state: 'absent'});
        expect([absent.verdict, absent.codes, isUnsettled(absent)]).toEqual(['attention', ['SESSION_ABSENT'], false]);
        expect(judge({state: 'absent'}, {outcomeReported: true})).toEqual(jasmine.objectContaining({verdict: 'ok', codes: []}));
    });
});

describe('model answer', () => {
    const answer = {verdict: 'attention', codes: ['MODEL_LOGIN_PROMPT'], summary: 'It asks\nfor a login.', recommendedOperatorSteps: ['Log in.']};

    it('keeps the rule codes and accepts one closed object, fenced or not', () => {
        const expected = {...answer, summary: 'It asks for a login.', codes: ['PANE_IDLE_AFTER_DISPATCH', 'MODEL_LOGIN_PROMPT']} as const;
        for (const text of [JSON.stringify(answer), `\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``]) {
            expect(parseModelFinding(text, ['PANE_IDLE_AFTER_DISPATCH']) as unknown).toEqual(expected);
        }
    });

    it('discards anything outside the shape', () => {
        for (const value of [
            {...answer, verdict: 'accepted'}, {...answer, codes: ['SESSION_ABSENT']}, {...answer, extra: 1},
            {...answer, recommendedOperatorSteps: 'rm -rf'}, {...answer, codes: Array(6).fill('MODEL_X')}, [answer], null
        ]) expect(parseModelFinding(JSON.stringify(value), [])).withContext(JSON.stringify(value)).toBeNull();
        expect(parseModelFinding('The worker looks fine.', [])).toBeNull();
        expect(parseModelFinding(JSON.stringify(answer).replace('{', '{"verdict":"ok",'), [])).toBeNull();
    });

    it('is asked about the bounded bundle only', () => {
        const evidence: BatchEvidence = {
            laneSlug: 'demo', batchId: 'MSP-01', session: 's', outcomeReported: false, route: ROUTED, tmux: pane('idle')
        };
        expect(evidenceBundle('heartbeat', evidence, judgeBatch(evidence))).toEqual({
            schemaVersion: 1, trigger: 'heartbeat', batchId: 'MSP-01', session: 's', ruleCodes: ['PANE_IDLE_AFTER_DISPATCH'],
            route: {model: 'gpt-5.6-luna', effort: 'medium'}, paneTail: 'idle'
        });
    });
});
