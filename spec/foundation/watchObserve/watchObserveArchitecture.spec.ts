/**
 * The authority boundary of the lane observer (`docs/spec/v1.md` §11.4): it can
 * read, remark, and append its own report. These gates keep an effect, an
 * authorization, or a second writer from being imported into it later.
 */
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const OBSERVE = join(process.cwd(), 'src', 'foundation', 'task', 'watch', 'observe');
const modules = readdirSync(OBSERVE).filter((name) => name.endsWith('.ts'));
const source = (name: string): string => readFileSync(join(OBSERVE, name), 'utf8');

const EFFECT_IMPORTS = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'[^']*\/effect\/index\.js'/gu;
const DISPATCH_IMPORTS = /from\s+'\.\.\/dispatch\/([A-Za-z]+)\.js'/gu;
const AUTHORITY = /EffectExecutor|WatchDispatcher|WatchAcceptApplier|DispatchAuthoriz|appendEffectPhase|acquireEffectLocks|nodeLaneMutationLock|CoordinatorQueue|CursorManager/u;
const TMUX_MUTATION = /kill-(?:session|server|pane|window)|send-keys|new-session|respawn/u;
const WRITE = /\b(?:writeFile|writeSync|appendFile|rename|unlink|rmSync|mkdirSync|openSync)/u;

describe('lane observer authority boundary', () => {
    it('sees the modules it guards', () => {
        expect(modules).toContain('WatchLaneObserver.ts');
        expect(AUTHORITY.test('new EffectExecutor({')).toBeTrue();
        expect(WRITE.test(source('observeJournal.ts'))).toBeTrue();
    });

    it('reaches no effect, authorization, queue, or cursor', () => {
        for (const name of modules) {
            expect(AUTHORITY.test(source(name))).withContext(name).toBeFalse();
            expect(source(name)).withContext(name).not.toMatch(/from\s+'[^']*\/(?:authorize|accept)\//u);
            for (const [, names] of source(name).matchAll(EFFECT_IMPORTS)) expect(names.trim()).withContext(name).toBe('nodeEffectFileSystem');
        }
    });

    it('takes only a name, a path, and a file reader from dispatch', () => {
        const used = modules.flatMap((name) => [...source(name).matchAll(DISPATCH_IMPORTS)].map(([, module]) => module));
        expect([...new Set(used)].sort()).toEqual(['ownedLaneFile', 'watchDispatchAuthority', 'watchDispatchLaunch']);
        for (const name of modules) expect(source(name)).withContext(name).not.toMatch(/readDispatch|requireDispatch|workerLaunchParameters|lanePinned/u);
    });

    it('cannot change a tmux session and writes only through its report', () => {
        for (const name of modules) expect(TMUX_MUTATION.test(source(name))).withContext(name).toBeFalse();
        expect(modules.filter((name) => WRITE.test(source(name)))).toEqual(['observeJournal.ts']);
        expect(source('observeJournal.ts')).toContain('WATCH_OBSERVE_JOURNAL_PATH');
    });
});
