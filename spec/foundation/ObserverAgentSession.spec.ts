/** The agent session adapter against a real tmux on a private socket, with a scripted CLI. */
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {ObserverAgentSession} from '../../src/foundation/runtime/index.js';

const SESSION = 'msp-observe-demo-kavan';
const MODEL = {adapter: 'claude' as const, model: 'cheap-1', effort: 'low' as const};
const AGENT = {session: SESSION, osUser: 'kavan', model: MODEL};

/**
 * Draws the conversation and the input box as Claude does, again after each change of the window. Files change it: with `dialog`, a question
 * takes the place of the box once something was typed; with `edit`, Enter only adds to the draft.
 */
const CLI = `printf '%s\\n' "$@" > args
stty -echo -icanon
buffer=''
history=''
measure() {
    columns=\$(tput cols)
    width=$((columns - 4))
    rule=\$(printf '─%.0s' $(seq "$columns"))
}
measure
wrap() {
    local at
    printf '❯\\302\\240%s' "\${1:0:width}"
    for ((at = width; at < \${#1}; at += width)); do printf '\\r\\n  %s' "\${1:at:width}"; done
}
draw() {
    printf '\\033[H\\033[2J'
    if [ -n "$history" ]; then wrap "$history"; printf '\\r\\n\\r\\n'; fi
    if [ -e dialog ] && [ -n "$buffer" ]; then printf 'Trust?\\r\\n❯ 1. Yes\\033[2;3H'; return; fi
    printf '%s\\r\\n' "$rule"
    if [ -z "$buffer" ]; then printf '❯\\302\\240\\033[s\\033[2mTry something\\033[0m'
    else wrap "$buffer"; printf '\\033[s'; fi
    printf '\\r\\n%s\\033[u' "$rule"
}
[ -e draft ] && buffer=$(cat draft)
draw
echo ready > ready
while true; do
    IFS= read -rN1 -t 0.1 key
    status=$?
    if [ "$status" -gt 128 ]; then
        if [ "\$(tput cols)" != "$columns" ]; then measure; draw; fi
        continue
    fi
    [ "$status" = 0 ] || exit
    if [ "$key" != $'\\n' ]; then buffer=$buffer$key
    elif [ -e dialog ]; then echo ANSWERED >> typed; buffer=''
    elif [ -e edit ]; then buffer="$buffer more"
    else printf '%s\\n' "$buffer" >> typed; history=$buffer; buffer=''; fi
    draw
done
`;

describe('ObserverAgentSession', () => {
    let root: string;
    const tmux = (...args: string[]) => spawnSync(join(root, 'tmux'), args, {encoding: 'utf8'});
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'wt-agent-'));
        writeFileSync(join(root, 'tmux'), `#!/bin/sh\nexec /usr/bin/tmux -S '${root}/sock' "$@"\n`, {mode: 0o755});
        // The login shell reads this file, so the scripted CLI wins over an installed one.
        writeFileSync(join(root, '.bash_profile'), `export PATH='${root}':/usr/bin:/bin\n`);
        writeFileSync(join(root, '.bashrc'), `export PATH='${root}':/usr/bin:/bin\n`);
        // Like the real CLI, the process is called `claude`, not after its interpreter.
        writeFileSync(join(root, 'claude'), `#!/bin/bash\nexec -a claude /bin/bash '${root}/cli' "$@"\n`, {mode: 0o755});
        writeFileSync(join(root, 'cli'), CLI);
    });
    afterEach(() => { tmux('kill-server'); rmSync(root, {recursive: true, force: true}); });

    const adapter = () => new ObserverAgentSession({cwd: root, path: `${root}:/usr/bin:/bin`, home: root, currentUser: 'kavan', settle: () => delay(50)});
    const launch = {...MODEL, session: SESSION, osUser: 'kavan', instruction: 'Observe.', state: '{"a":"$(id)"}'};
    const eventually = async (file: string): Promise<string> => {
        for (const until = Date.now() + 10_000; Date.now() < until;) {
            try { const text = readFileSync(join(root, file), 'utf8'); if (text !== '') return text; } catch { /* not yet */ }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error(`${file} never appeared`);
    };

    it('starts the CLI without tools and types literal lines into exactly that session', async () => {
        expect(await adapter().start(launch)).toBeTrue();
        await eventually('ready');
        const args = (await eventually('args')).split('\n');
        expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual(['--tools', '']);
        expect(args).toContain('{"a":"$(id)"}');
        expect(await adapter().start(launch)).toBeFalse();
        expect(await adapter().room(AGENT)).toBe(1_200);
        expect(await adapter().send(AGENT, '{"card":"Enter $(id)"};')).toBe('submitted');
        expect(await eventually('typed')).toBe('{"card":"Enter $(id)"};\n');
    }, 30_000);

    it('types nothing into a session, pane, or mode that is not the agent it started', async () => {
        await adapter().start(launch);
        await eventually('ready');
        const others = [{model: {...MODEL, adapter: 'codex-cli' as const}}, {model: {...MODEL, model: 'cheap-2'}}, {model: {...MODEL, effort: 'high' as const}}, {osUser: 'kavan2'}];
        for (const other of others) expect(await adapter().room({...AGENT, ...other})).toBeNull();
        for (const other of others) expect(await adapter().send({...AGENT, ...other}, 'x')).toBe('refused');
        expect(await adapter().send(AGENT, 'x', () => false)).toBe('withdrawn');
        tmux('copy-mode', '-t', `=${SESSION}:`);
        expect(await adapter().send(AGENT, 'x')).toBe('refused');
        tmux('send-keys', '-t', `=${SESSION}:`, '-X', 'cancel');
        tmux('split-window', '-t', `=${SESSION}:`, 'sleep 60');
        expect(await adapter().send(AGENT, 'x')).toBe('refused');
        tmux('kill-server');
        rmSync(join(root, 'typed'), {force: true});
        for (const command of ['cat > typed', join(root, 'claude')]) {
            tmux('new-session', '-d', '-c', root, '-s', SESSION, command);
            expect(await adapter().send(AGENT, 'x')).withContext(command).toBe('refused');
            expect(existsSync(join(root, 'typed')) ? readFileSync(join(root, 'typed'), 'utf8') : '').toBe('');
            tmux('kill-server');
        }
    }, 30_000);

    it('submits nothing over a draft, and answers no dialog that opened after the typing', async () => {
        for (const file of ['draft', 'dialog']) {
            writeFileSync(join(root, file), 'mine');
            rmSync(join(root, 'ready'), {force: true});
            await adapter().start(launch);
            await eventually('ready');
            expect(await adapter().send(AGENT, '{"card":1}')).withContext(file).toBe('refused');
            await delay(100);
            // A draft is not even typed over.
            if (file === 'draft') expect(tmux('capture-pane', '-p', '-t', `=${SESSION}:`).stdout).not.toContain('card');
            expect(existsSync(join(root, 'typed'))).withContext(file).toBeFalse();
            tmux('kill-server');
            rmSync(join(root, file));
        }
    }, 30_000);

    it('is not submitted when Enter only changed the draft', async () => {
        writeFileSync(join(root, 'edit'), '');
        await adapter().start(launch);
        await eventually('ready');
        expect(await adapter().send(AGENT, '{"card":1}')).toBe('unconfirmed');
        expect(await adapter().room(AGENT)).toBe(0);
    }, 30_000);

    it('types a long card in pieces and submits all of it', async () => {
        await adapter().start(launch);
        await eventually('ready');
        const card = `{"text":"${'word; '.repeat(180)}"}`;
        expect(await adapter().send(AGENT, card)).toBe('submitted');
        expect(await eventually('typed')).toBe(`${card}\n`);
        expect(await adapter().send(AGENT, 'x'.repeat(1_300))).toBe('refused');
    }, 60_000);

    it('takes a line only in one row, and gives the window its width back once nobody is attached', async () => {
        const resized = async (width: number) => {
            for (const until = Date.now() + 5_000; Date.now() < until; await delay(50)) if (tmux('display-message', '-p', '-t', `=${SESSION}:`, '#{pane_width}').stdout.trim() === String(width)) return;
            throw new Error(`never ${width} columns wide`);
        };
        await adapter().start(launch);
        await eventually('ready');
        // Another tmux server is the terminal of the person who attaches.
        const terminal = (...args: string[]) => spawnSync('/usr/bin/tmux', ['-S', join(root, 'person'), ...args], {encoding: 'utf8'});
        const attach = () => terminal('-f', '/dev/null', 'new-session', '-d', '-x', '90', '-y', '30', `TMUX= '${join(root, 'tmux')}' attach -t '=${SESSION}'`);
        try {
            for (let turn = 0; turn < 2; turn += 1) {
                attach();
                await resized(90);
                await delay(200);
                expect(await adapter().room(AGENT)).toBe(85);
                expect(await adapter().send(AGENT, 'x'.repeat(86))).toBe('refused');
                terminal('kill-server');
                await delay(200);
                expect(await adapter().room(AGENT)).toBe(0);
                await resized(1_220);
                await delay(200);
                expect(await adapter().room(AGENT)).toBe(1_200);
            }
        } finally { terminal('kill-server'); }
    }, 60_000);

    it('does not press Enter when the permission ends while it types, and leaves the draft', async () => {
        await adapter().start(launch);
        await eventually('ready');
        const card = `{"text":"${'x'.repeat(230)}"}`;
        const shown = () => tmux('capture-pane', '-p', '-t', `=${SESSION}:`).stdout;
        // Two pieces were typed and seen; only Enter is left.
        expect(await adapter().send(AGENT, card, () => !shown().includes('x"}'))).toBe('withdrawn');
        expect([shown().includes('x"}'), existsSync(join(root, 'typed'))]).toEqual([true, false]);
        expect([await adapter().room(AGENT), await adapter().send(AGENT, card)]).toEqual([0, 'refused']);
    }, 30_000);

    it('reaches another account through sudo and no other kind of session', async () => {
        writeFileSync(join(root, 'tmux'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${root}/argv'\n`, {mode: 0o755});
        await adapter().start({...launch, osUser: 'kavan2'});
        expect(readFileSync(join(root, 'argv'), 'utf8')).toContain('sudo\n-n\n-H\n-u\nkavan2\n--\nbash\n-lic\n');
        await expectAsync(adapter().send({...AGENT, session: 'msp-batch-MSP-01'}, 'x')).toBeRejectedWithError(TypeError);
        await expectAsync(adapter().send(AGENT, 'a\nb')).toBeRejectedWithError(TypeError);
        await expectAsync(adapter().start({...launch, osUser: 'root'})).toBeRejectedWithError(TypeError);
        await expectAsync(adapter().start({...launch, session: 'msp-review-MSP-01-kavan'})).toBeRejectedWithError(TypeError);
    });
});
