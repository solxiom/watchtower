import {existsSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createWatchtowerError} from '../../contracts/errors.js';

/** The installed Watchtower package root: the nearest ancestor of this module that owns a package.json. */
export function resolvePackageRoot(start: string = dirname(fileURLToPath(import.meta.url))): string {
    let current = start;
    while (!existsSync(join(current, 'package.json'))) {
        const parent = dirname(current);
        if (parent === current) {
            throw createWatchtowerError('ERR_INTERNAL', {
                operation: 'resolve package root', target: 'package.json',
                remediation: 'Restore the package root and its package.json file.'
            });
        }
        current = parent;
    }
    return current;
}
