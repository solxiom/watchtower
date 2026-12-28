/**
 * Process entry preloaded (`node --import`) into the pinned NVB child, and only
 * there: importing it installs the resolution policy of
 * `runtimeClosureResolution.ts` for the life of that process.
 *
 * It is a configuration boundary, so it reads its one input, the
 * specification-owned `WT_RUNTIME_ROOT` (`docs/spec/v1.md` §12), directly. The
 * closure anchor is this module's own identity, which follows the installed
 * package wherever it is relocated. Anything missing stops the child before a
 * handler loads.
 */
import nodeModule from 'node:module';
import {dirname, isAbsolute, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {LaneTaskRuntimeError} from '../../../contracts/taskRuntime.js';
import {packagedBuilderEntry} from './packagedNvbRunner.js';
import {createRuntimeClosureResolveHook, type ModuleResolveHook} from './runtimeClosureResolution.js';
import {nodeRuntimeFileSystem} from './runtimeFileSystem.js';

type RegisterHooks = (hooks: {readonly resolve: ModuleResolveHook}) => unknown;

requireRegisterHooks()({
    resolve: createRuntimeClosureResolveHook({
        runtimeRootUrl: directoryUrl(requireRuntimeRootPath(process.env.WT_RUNTIME_ROOT)),
        closureAnchorUrl: import.meta.url,
        builderRootUrl: directoryUrl(dirname(packagedBuilderEntry()))
    })
});

/** The pinned `@types/node` predates `module.registerHooks`; the supported Node engine has it. */
function requireRegisterHooks(): RegisterHooks {
    const candidate: unknown = Reflect.get(nodeModule, 'registerHooks');
    if (!isRegisterHooks(candidate)) {
        throw new LaneTaskRuntimeError('TASK_RUNTIME_RUNNER_UNAVAILABLE', 'node',
            'This Node executable does not provide synchronous module resolution hooks.');
    }
    return candidate;
}

function isRegisterHooks(value: unknown): value is RegisterHooks {
    return typeof value === 'function';
}

/** Module URLs are canonical, so the root they are compared with must be too. */
function requireRuntimeRootPath(value: string | undefined): string {
    const observed = value !== undefined && isAbsolute(value) ? nodeRuntimeFileSystem.observe(value) : null;
    if (observed?.kind !== 'directory') {
        throw new LaneTaskRuntimeError('TASK_RUNTIME_ENVIRONMENT_INVALID', 'WT_RUNTIME_ROOT',
            'The pinned NVB child requires the immutable runtime root it executes.');
    }
    return observed.canonicalPath;
}

function directoryUrl(path: string): string {
    return pathToFileURL(`${path}${sep}`).href;
}
