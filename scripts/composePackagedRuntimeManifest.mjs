/**
 * Binds dist/runtime/manifest.json to the bytes the package really ships.
 *
 * The committed runtime/manifest.json inventories the runtime-nvb *sources*;
 * the package ships compiled modules, and a staged runtime root additionally
 * needs the few package files those modules reach outside runtime-nvb/. This
 * keeps every committed field except `assets`, which becomes the complete,
 * package-root-relative inventory that `wt init` stages.
 */
import {createHash} from 'node:crypto';
import {readFile, readdir, stat, writeFile} from 'node:fs/promises';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';

const DIST_ROOT = resolve('dist');
const MANIFEST = join(DIST_ROOT, 'runtime', 'manifest.json');
const REFERENCES = [
    /(?:^|[\s;}])(?:import|export)\s[^'";]*?from\s*['"](\.{1,2}\/[^'"]+)['"]/gu,
    /(?:^|[\s;(=])import\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/gu,
    /new URL\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url/gu
];

async function filesBelow(directory) {
    const entries = await readdir(directory, {withFileTypes: true});
    const nested = await Promise.all(entries.map((entry) => {
        const target = join(directory, entry.name);
        if (entry.isDirectory()) return filesBelow(target);
        if (!entry.isFile()) throw new Error(`DIST_RUNTIME_ASSET_INVALID: ${relative(DIST_ROOT, target)}`);
        return [target];
    }));
    return nested.flat();
}

/** Every packaged file reachable through relative references, so no staged module dangles. */
async function closure(roots) {
    const seen = new Set(roots);
    const queue = [...roots];
    while (queue.length > 0) {
        const file = queue.pop();
        if (!file.endsWith('.js')) continue;
        const text = await readFile(file, 'utf8');
        for (const [, specifier] of REFERENCES.flatMap((pattern) => [...text.matchAll(pattern)])) {
            const target = resolve(dirname(file), specifier);
            const path = relative(DIST_ROOT, target);
            const status = await stat(target).catch(() => null);
            if (path.startsWith('..') || isAbsolute(path) || !status?.isFile()) {
                throw new Error(`DIST_RUNTIME_REFERENCE_UNRESOLVED: ${relative(DIST_ROOT, file)} -> ${specifier}`);
            }
            if (!seen.has(target)) { seen.add(target); queue.push(target); }
        }
    }
    return [...seen];
}

async function asset(file) {
    return {
        path: relative(DIST_ROOT, file).split(sep).join('/'),
        sha256: `sha256:${createHash('sha256').update(await readFile(file)).digest('hex')}`,
        mode: ((await stat(file)).mode & 0o111) === 0 ? '0644' : '0755'
    };
}

const manifest = JSON.parse(await readFile(resolve('runtime', 'manifest.json'), 'utf8'));
const files = await closure(await filesBelow(join(DIST_ROOT, 'runtime-nvb')));
const assets = await Promise.all(files.map(asset));
assets.sort((left, right) => (left.path < right.path ? -1 : 1));
await writeFile(MANIFEST, `${JSON.stringify({...manifest, assets}, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ok: true, assetCount: assets.length,
    outsideRuntimeNvb: assets.filter((item) => !item.path.startsWith('runtime-nvb/')).length})}\n`);
