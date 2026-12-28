import {createRuntimeClosureResolveHook} from '../../src/foundation/task/runtime/runtimeClosureResolution.js';

const RUNTIME = 'file:///data/runtimes/1.0.0/';
const ANCHOR = 'file:///prefix/watchtower/src/preload.js';
const BUILDER = 'file:///prefix/watchtower/node_modules/@nirvana/builder/';
const HANDLER = `${RUNTIME}runtime-nvb/handlers/Handler.js`;

interface Observed {
    readonly specifier: string;
    readonly parentURL: string | undefined;
}

function resolveFrom(parentURL: string | undefined, specifier: string): Observed {
    let observed: Observed | undefined;
    createRuntimeClosureResolveHook({runtimeRootUrl: RUNTIME, closureAnchorUrl: ANCHOR, builderRootUrl: BUILDER})(
        specifier, {parentURL}, (next, context) => {
            observed = {specifier: next, parentURL: context.parentURL};
            return {url: 'file:///resolved.js'};
        });
    if (observed === undefined) throw new Error('the hook never delegated');
    return observed;
}

describe('runtime closure module resolution', () => {
    it('anchors package imports of staged modules at the installed closure', () => {
        for (const specifier of ['@nirvana/builder', '@nirvana/commons/foundation/db', 'ajv/dist/2020.js']) {
            expect(resolveFrom(HANDLER, specifier)).toEqual({specifier, parentURL: ANCHOR});
        }
    });

    it('leaves self-locating specifiers of staged modules alone', () => {
        for (const specifier of ['./smoke.js', '../foundation/x.js', '/abs/x.js', 'node:fs', 'file:///x.js', '#internal']) {
            expect(resolveFrom(HANDLER, specifier)).toEqual({specifier, parentURL: HANDLER});
        }
    });

    it('does not touch modules outside the runtime root, including a sibling prefix', () => {
        for (const parent of [undefined, 'file:///data/runtimes/1.0.0-evil/x.js', `${BUILDER}index.js`]) {
            expect(resolveFrom(parent, '@nirvana/b-core')).toEqual({specifier: '@nirvana/b-core', parentURL: parent});
        }
    });

    it('keeps the runner on its own implementation when it selects a project installation', () => {
        const project = 'file:///repo/node_modules/@nirvana/builder/src/cli/cli-main.js';
        expect(resolveFrom(`${BUILDER}cli.js`, project).specifier).toBe(`${BUILDER}src/cli/cli-main.js`);
        expect(resolveFrom(`${BUILDER}cli.js`, './src/cli/x.js').specifier).toBe('./src/cli/x.js');
    });

    it('declares staged .js files as modules whatever an ancestor package.json says, and nothing else', () => {
        const hook = createRuntimeClosureResolveHook({runtimeRootUrl: RUNTIME, closureAnchorUrl: ANCHOR, builderRootUrl: BUILDER});
        const formatOf = (url: string) => hook(url, {}, () => ({url, format: 'commonjs'})).format;
        expect(formatOf(HANDLER)).toBe('module');
        expect(formatOf(`${RUNTIME}runtime-nvb/runtime-nvb.json`)).toBe('commonjs');
        expect(formatOf('file:///repo/x.js')).toBe('commonjs');
    });

    it('propagates a package the closure lacks instead of searching again', () => {
        let attempts = 0;
        const hook = createRuntimeClosureResolveHook({runtimeRootUrl: RUNTIME, closureAnchorUrl: ANCHOR, builderRootUrl: BUILDER});
        expect(() => hook('absent', {parentURL: HANDLER}, () => {
            attempts += 1;
            throw new Error('ERR_MODULE_NOT_FOUND');
        })).toThrowError('ERR_MODULE_NOT_FOUND');
        expect(attempts).toBe(1);
    });
});
