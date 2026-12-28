/**
 * Runs lane actions through the product modules of an *installed* Watchtower
 * package against a lane's own pinned staged runtime.
 *
 * argv: <installed package root> <lane directory> <actionId> [<actionId> ...]
 *
 * Unlike `installedRuntimeProbe.mjs`, nothing is injected: the pin, the version,
 * and the runtime root come from the lane's `install.json` and the data home the
 * installed `RuntimeCatalog` resolves. Every requested action is read-only.
 */
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const [packageRoot, laneDir, ...actionIds] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(join(packageRoot, 'src', 'foundation', path)).href);
const {RuntimeCatalog} = await load('runtime/index.js');
const {NirvanaLaneTaskRunner} = await load('task/runtime/index.js');

const lane = JSON.parse(readFileSync(join(laneDir, 'lane.json'), 'utf8'));
const install = JSON.parse(readFileSync(join(laneDir, 'install.json'), 'utf8'));
const catalog = new RuntimeCatalog();
const runtimeRoot = catalog.getRuntimeRoot(install.runtimeVersion);
const context = {
    workspace: resolve(laneDir, '..', '..', '..'), laneId: lane.laneId, initiativeId: lane.initiativeId,
    laneSlug: lane.slug, laneDir, homeRepositoryId: lane.controlHomeRepository,
    repositoriesFile: join(laneDir, 'repositories.local.json'), runtimeRoot,
    runtimeVersion: install.runtimeVersion, knowledgeRoot: catalog.getKnowledgeRoot(install.knowledgeVersion),
    baseEnvironment: {path: process.env.PATH ?? '', home: process.env.HOME ?? ''}
};
const INPUTS = {
    'runtime.smoke': {schemaVersion: 1, operation: 'runtime-smoke'},
    'coordinator.poll-triggers': {
        schemaVersion: 2, operation: 'poll-triggers', laneDir, fromSequence: 0, fromByteOffset: 0,
        expected: null, worker: {fromSequence: 0, fromByteOffset: 0, expected: null}, limit: 16
    }
};

const runner = new NirvanaLaneTaskRunner({runtimeRoots: {resolveRuntimeRoot: (version) => catalog.getRuntimeRoot(version)}});
const runs = {};
for (const actionId of actionIds) {
    try {
        const {events, ...result} = await runner.run({actionId, input: INPUTS[actionId], context});
        runs[actionId] = {...result, eventCount: events.length};
    } catch (error) {
        runs[actionId] = {outcome: 'refused', reason: error?.reason ?? String(error)};
    }
}
process.stdout.write(`${JSON.stringify({runtimeRoot, runs})}\n`);
