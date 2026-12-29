/** The agent session adapter against a real tmux on a private socket, with a scripted CLI. */
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ObserverAgentSession} from '../../src/foundation/runtime/index.js';

const SESSION = 'msp-observe-demo-kavan';

describe('ObserverAgentSession', () => {
    let root: string;
    const tmux = (...args: string[]) => spawnSync(join(root, 'tmux'), args, {encoding: 'utf8'});
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'wt-agent-'));
        writeFileSync(join(root, 'tmux'), `#!/bin/sh\nexec /usr/bin/tmux -S '${root}/sock' "$@"\n`, {mode: 0o755});
        // The login shell reads this file, so the scripted CLI wins over an installed one.
        writeFileSync(join(root, '.bash_profile'), `export PATH='${root}':/usr/bin:/bin\n`);
        writeFileSync(join(root, '.bashrc'), `export PATH='${root}':/usr/bin:/bin\n`);
        writeFileSync(join(root, 'claude'), '#!/bin/bash\nprintf "%s\\n" "$@" > args\nwhile IFS= read -r line; do printf "%s\\n" "$line" >> typed; done\n', {mode: 0o755});
    });
    afterEach(() => { tmux('kill-server'); rmSync(root, {recursive: true, force: true}); });

    const adapter = () => new ObserverAgentSession({cwd: root, path: `${root}:/usr/bin:/bin`, home: root, currentUser: 'kavan', settle: async () => undefined});
    const launch = {adapter: 'claude' as const, model: 'cheap-1', effort: 'low' as const, session: SESSION, osUser: 'kavan', instruction: 'Observe.', state: '{"a":"$(id)"}'};
    const eventually = async (file: string): Promise<string> => {
        for (const until = Date.now() + 10_000; Date.now() < until;) {
            try { const text = readFileSync(join(root, file), 'utf8'); if (text !== '') return text; } catch { /* not yet */ }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error(`${file} never appeared`);
    };

    it('starts the CLI without tools and types literal lines into exactly that session', async () => {
        expect(await adapter().start(launch)).toBeTrue();
        const args = (await eventually('args')).split('\n');
        expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual(['--tools', '']);
        expect(args).toContain('{"a":"$(id)"}');
        expect(await adapter().start(launch)).toBeFalse();
        expect(await adapter().send(SESSION, '{"card":"Enter $(id)"};')).toBeTrue();
        expect(await eventually('typed')).toBe('{"card":"Enter $(id)"};\n');
    }, 30_000);

    it('reaches another account through sudo and no other kind of session', async () => {
        writeFileSync(join(root, 'tmux'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${root}/argv'\n`, {mode: 0o755});
        await adapter().start({...launch, osUser: 'kavan2'});
        expect(readFileSync(join(root, 'argv'), 'utf8')).toContain('sudo\n-n\n-H\n-u\nkavan2\n--\nbash\n-lic\n');
        await expectAsync(adapter().send('msp-batch-MSP-01', 'x')).toBeRejectedWithError(TypeError);
        await expectAsync(adapter().send(SESSION, 'a\nb')).toBeRejectedWithError(TypeError);
        await expectAsync(adapter().start({...launch, osUser: 'root'})).toBeRejectedWithError(TypeError);
        await expectAsync(adapter().start({...launch, session: 'msp-review-MSP-01-kavan'})).toBeRejectedWithError(TypeError);
    });
});
