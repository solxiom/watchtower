/**
 * The authority boundary of the lane observer (`docs/spec/v1.md` §11.4): it can
 * read, remark, and write its own reports and state. These gates keep an effect, an
 * authorization, or a second writer from being imported into it later.
 */
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const OBSERVE = join(process.cwd(), 'src', 'foundation', 'task', 'watch', 'observe');
const modules = readdirSync(OBSERVE).filter((name) => name.endsWith('.ts'));
const source = (name: string): string => readFileSync(join(OBSERVE, name), 'utf8');

const GUARD = join(OBSERVE, '..', 'guard');
const guards = readdirSync(GUARD).filter((name) => name.endsWith('.ts'));
const guard = (name: string): string => readFileSync(join(GUARD, name), 'utf8');

const EFFECT_IMPORTS = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'[^']*\/effect\/index\.js'/gu;
const DISPATCH_IMPORTS = /from\s+'\.\.\/dispatch\/([A-Za-z]+)\.js'/gu;
const AUTHORITY = /EffectExecutor|WatchDispatcher|WatchAcceptApplier|DispatchAuthoriz|appendEffectPhase|acquireEffectLocks|nodeLaneMutationLock|CoordinatorQueue|CursorManager/u;
const TMUX_MUTATION = /kill-(?:session|server|pane|window)|send-keys|new-session|respawn/u;
const WRITE = /\b(?:writeFile|writeSync|appendFile|rename|unlink|rmSync|mkdirSync|openSync|createExclusive|replaceLaneFile)/u;

describe('lane observer authority boundary', () => {
    it('sees the modules it guards', () => {
        expect(modules).toContain('WatchLaneObserver.ts');
        expect(AUTHORITY.test('new EffectExecutor({')).toBeTrue();
        expect(WRITE.test(source('observerStateFile.ts'))).toBeTrue();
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

    it('changes no worker session, and reaches its own only through the session adapter', () => {
        // One sentence tells the operator how to close a finished reviewer; nothing here runs it.
        const advice = 'steps.push(`Close the finished reviewer session: tmux kill-session -t =${name}`)';
        expect(source('observeFinding.ts').split(advice).length).toBe(2);
        for (const name of modules) expect(TMUX_MUTATION.test(source(name).replace(advice, ''))).withContext(name).toBeFalse();
        expect(modules.filter((name) => source(name).includes('ObserverAgentSession'))).toEqual(['watchObserveComposition.ts']);
        const adapter = readFileSync(join(process.cwd(), 'src', 'foundation', 'runtime', 'tmuxPane', 'ObserverAgentSession.ts'), 'utf8');
        expect(adapter).not.toMatch(/kill-|respawn/u);
        expect(adapter).toContain('-observe-');
    });

    it('writes only its reports, its state, and the dispatch edges', () => {
        expect(modules.filter((name) => WRITE.test(source(name)))).toEqual(['observerStateFile.ts']);
        const appended = modules.flatMap((name) => [...source(name).matchAll(/appendLaneLine\(laneDir, ([A-Z_]+)/gu)].map(([, path]) => path));
        expect(appended.sort()).toEqual(['WATCH_ATTENTION_PATH', 'WATCH_OBSERVE_JOURNAL_PATH']);
        for (const name of guards) {
            expect(AUTHORITY.test(guard(name))).withContext(name).toBeFalse();
            expect(guard(name)).withContext(name).not.toMatch(/watch-dispatch\.json|record-acceptance/u);
        }
        expect(guards.filter((name) => guard(name).includes('appendLaneLine(laneDir'))).toEqual(['dispatchEdgeFile.ts']);
    });

    it('settles signals only through the inbox port it is given, and never emits one', () => {
        expect(modules.filter((name) => source(name).includes('WorkerSignalInbox'))).toEqual(['watchObserveComposition.ts']);
        for (const name of modules) {
            expect(source(name)).withContext(name).not.toMatch(/WorkerSignalEmitter|WorkerEventWriter|workerSignalJournal|workerEventPersistence/u);
        }
    });

    it('can escalate only through the port it is given', () => {
        for (const name of modules) expect(source(name)).withContext(name).not.toMatch(/coordinator\/mutation|watchEscalation/u);
    });
});
