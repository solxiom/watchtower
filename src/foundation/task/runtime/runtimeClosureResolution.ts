/**
 * Module resolution policy for the pinned NVB child process.
 *
 * A lane-pinned runtime tree is immutable and carries no `node_modules`, yet its
 * handlers import `@nirvana/builder` and a few other packages by bare name. Node
 * would search the ancestors of the staged tree for them: normally that fails,
 * and where it succeeds it finds whatever an operator happens to keep in their
 * home directory. This policy answers those imports from the dependency closure
 * of the installed Watchtower package and from nowhere else.
 *
 * `NODE_PATH` cannot express this: Node ignores it for ECMAScript modules, and
 * the packaged handlers are ECMAScript modules.
 *
 * The staged tree has no `package.json` either, so Node would read the module
 * type of `.js` files from an ancestor directory; a `"type": "commonjs"` in an
 * operator's home would break every handler. The packaged tree is ECMAScript
 * modules only, and this policy says so.
 *
 * `NIRVANA_API_GAP` (pinned `@nirvana/builder@1.0.0`): `cli.js` looks upward from
 * `--cwd` for a project and, on finding one, imports that project's
 * `node_modules/@nirvana/builder/src/cli/cli-main.js` in place of its own. There
 * is no option to disable that, and a lane's `--cwd` is a participating
 * repository, so this policy keeps the runner on its own implementation.
 */

/** The part of Node's resolve-hook context this policy reads. */
export interface ModuleResolveContext {
    readonly parentURL?: string | undefined;
}

export interface ModuleResolution {
    readonly url: string;
    readonly format?: string | null | undefined;
}

export type NextModuleResolve = (specifier: string, context: ModuleResolveContext) => ModuleResolution;

export type ModuleResolveHook = (
    specifier: string, context: ModuleResolveContext, nextResolve: NextModuleResolve
) => ModuleResolution;

export interface RuntimeClosureBoundary {
    /** Directory URL, with trailing slash, of the canonical immutable runtime root. */
    readonly runtimeRootUrl: string;
    /** Module URL inside the installed Watchtower package that anchors its closure. */
    readonly closureAnchorUrl: string;
    /** Directory URL, with trailing slash, of the closure's own NVB builder package. */
    readonly builderRootUrl: string;
}

/** Relative, absolute, subpath-import, and URL specifiers name their own target. */
const SELF_LOCATING = /^(?:[./#]|[a-z][a-z0-9+.-]*:)/iu;
const RUNNER_FRONT_DOOR = 'cli.js';
const RUNNER_MAIN = 'src/cli/cli-main.js';

/** Build the resolve hook. A package the closure lacks is an error, never a second search. */
export function createRuntimeClosureResolveHook(boundary: RuntimeClosureBoundary): ModuleResolveHook {
    const runnerFrontDoor = `${boundary.builderRootUrl}${RUNNER_FRONT_DOOR}`;
    const runnerMain = `${boundary.builderRootUrl}${RUNNER_MAIN}`;
    return (specifier, context, nextResolve) => {
        const parent = context.parentURL ?? '';
        if (parent.startsWith(boundary.runtimeRootUrl) && !SELF_LOCATING.test(specifier)) {
            return nextResolve(specifier, {...context, parentURL: boundary.closureAnchorUrl});
        }
        if (parent === runnerFrontDoor && specifier.startsWith('file:')) {
            return nextResolve(runnerMain, context);
        }
        const resolved = nextResolve(specifier, context);
        return resolved.url.startsWith(boundary.runtimeRootUrl) && resolved.url.endsWith('.js')
            ? {...resolved, format: 'module'}
            : resolved;
    };
}
