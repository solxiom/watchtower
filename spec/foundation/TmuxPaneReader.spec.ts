/** The pane reader against a scripted `tmux` on a private PATH. */
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TmuxPaneReader} from '../../src/foundation/runtime/index.js';

describe('TmuxPaneReader', () => {
    let root: string;
    beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'wt-pane-')); });
    afterEach(() => { rmSync(root, {recursive: true, force: true}); });
    const script = (body: string): void => { writeFileSync(join(root, 'tmux'), `#!/bin/sh\n${body}\n`, {mode: 0o755}); };
    const reader = (timeoutMs?: number) => new TmuxPaneReader({cwd: root, path: `${root}:/usr/bin:/bin`, timeoutMs});

    it('prints one exactly named session and passes nothing else to tmux', async () => {
        script('echo "$@" > args; echo pane text');
        expect(await reader().captureVisiblePane('msp-batch-MSP-01')).toBe('pane text\n');
        expect(readFileSync(join(root, 'args'), 'utf8')).toBe('capture-pane -p -J -t =msp-batch-MSP-01:\n');
    });

    it('refuses any other target before starting tmux', async () => {
        script('touch started');
        for (const session of ['', 'a:1.2', 'a.b', '=a', 'a b', '-t']) {
            await expectAsync(reader().captureVisiblePane(session)).withContext(session).toBeRejectedWithError(TypeError);
        }
        expect(() => readFileSync(join(root, 'started'))).toThrow();
    });

    it('rejects when tmux fails or does not answer in time', async () => {
        script('echo "no server running" >&2; exit 1');
        await expectAsync(reader().captureVisiblePane('a')).toBeRejectedWithError('tmux did not print the pane.');
        script('exec sleep 30');
        await expectAsync(reader(50).captureVisiblePane('a')).toBeRejectedWithError('tmux did not print the pane.');
    });
});
