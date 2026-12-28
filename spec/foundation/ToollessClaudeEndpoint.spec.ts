/** The model endpoint against a scripted `claude` on a private PATH; no real CLI is reachable. */
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ToollessClaudeEndpoint} from '../../src/foundation/runtime/index.js';

describe('ToollessClaudeEndpoint', () => {
    let root: string;
    beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'wt-claude-')); });
    afterEach(() => { rmSync(root, {recursive: true, force: true}); });

    const script = (body: string): void => { writeFileSync(join(root, 'claude'), `#!/bin/bash\n${body}\n`, {mode: 0o755}); };
    const endpoint = (timeoutMs?: number) => new ToollessClaudeEndpoint({cwd: root, path: `${root}:/usr/bin:/bin`, home: root, timeoutMs});
    const request = (overrides: {model?: string; input?: string; cancellation?: AbortSignal} = {}) => ({
        model: 'cheap-1', effort: 'low' as const, instruction: 'Answer.', input: '{"a":"$(id) `id` \'"}',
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
