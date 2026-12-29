/** The model endpoint against scripted CLIs on a private PATH; no real CLI is reachable. */
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {WatchObserverAdapter} from '../../src/contracts/watchObserver.js';
import {ObserverModelEndpoint} from '../../src/foundation/runtime/index.js';

describe('ObserverModelEndpoint', () => {
    let root: string;
    beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'wt-claude-')); });
    afterEach(() => { rmSync(root, {recursive: true, force: true}); });

    const script = (body: string, cli = 'claude'): void => { writeFileSync(join(root, cli), `#!/bin/bash\n${body}\n`, {mode: 0o755}); };
    const endpoint = (timeoutMs?: number) => new ObserverModelEndpoint({cwd: root, path: `${root}:/usr/bin:/bin`, home: root, timeoutMs});
    const request = (overrides: {adapter?: WatchObserverAdapter; model?: string; input?: string; cancellation?: AbortSignal} = {}) => ({
        adapter: 'claude' as WatchObserverAdapter, model: 'cheap-1', effort: 'low' as const, instruction: 'Answer.', input: '{"a":"$(id) `id` \'"}',
        cancellation: new AbortController().signal, ...overrides
    });

    it('sends the input on stdin only, with every tool removed', async () => {
        script('printf "%s\\n" "$@" > args; cat');
        const input = request().input;
        expect(await endpoint().ask(request())).toBe(`${input}\n`);
        const args = readFileSync(join(root, 'args'), 'utf8').split('\n');
        expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual(['--tools', '']);
        for (const flag of ['-p', '--safe-mode', '--strict-mcp-config', '--no-session-persistence']) expect(args).toContain(flag);
        expect(args.join('\n')).not.toContain('$(id)');
    });

    it('starts the CLI the adapter names, read-only, with the chosen model and effort', async () => {
        const record = 'printf "%s\\n" "$@" > args; printf %s "$OPENCODE_CONFIG_CONTENT" > config; cat';
        script(record, 'codex');
        script(record, 'opencode');
        expect(await endpoint().ask(request({adapter: 'codex-cli', model: 'gpt-x'}))).toBe(`${request().input}\n`);
        const codex = readFileSync(join(root, 'args'), 'utf8');
        for (const part of ['exec\n-m\ngpt-x\n', 'model_reasoning_effort="low"', '--sandbox\nread-only\n']) expect(codex).toContain(part);
        expect(await endpoint().ask(request({adapter: 'opencode-cli', model: 'lab/m-1'}))).toBe(`${request().input}\n`);
        expect(readFileSync(join(root, 'args'), 'utf8')).toContain('-m\nlab/m-1#low\n');
        expect(JSON.parse(readFileSync(join(root, 'config'), 'utf8'))).toEqual({model: 'lab/m-1#low', permission: {'*': 'deny'}});
    });

    it('answers null for a failed, absent, slow, cancelled, or oversized run', async () => {
        expect(await endpoint().ask(request())).toBeNull();
        script('echo partial; exit 3');
        expect(await endpoint().ask(request())).toBeNull();
        script('head -c 20000 /dev/zero | tr "\\0" x');
        expect(await endpoint().ask(request())).toBeNull();
        script('exec sleep 30');
        const started = Date.now();
        expect(await endpoint(50).ask(request())).toBeNull();
        const abort = new AbortController();
        setTimeout(() => { abort.abort(); }, 50);
        expect(await endpoint().ask(request({cancellation: abort.signal}))).toBeNull();
        expect(Date.now() - started).toBeLessThan(5_000);
    });

    it('starts nothing for a model name that is not one or an input over the bound', async () => {
        script('touch started');
        expect(await endpoint().ask(request({model: '--dangerous'}))).toBeNull();
        expect(await endpoint().ask(request({input: 'x'.repeat(64 * 1024 + 1)}))).toBeNull();
        expect(() => readFileSync(join(root, 'started'))).toThrow();
    });
});
