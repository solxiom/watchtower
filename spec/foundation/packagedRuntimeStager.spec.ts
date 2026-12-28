/** First-use staging of packaged versions (`docs/spec/v1.md` §7.1, §11.1 step 10). */
import {existsSync, mkdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {RuntimeManifestV1} from '../../src/contracts/runtimeKnowledgeManifests.js';
import {RuntimeCatalog, PackagedRuntimeStager} from '../../src/foundation/runtime/index.js';
import {pendingPublicationPath} from '../../src/foundation/runtime/catalog/PendingVersionPublication.js';
import {
    cleanupFixture, expectCatalogError, knowledgeManifest, makeRuntimeCatalogFixture, runtimeManifest, workerText,
    type RuntimeCatalogFixture
} from './support/runtimeCatalogFixtures.js';

const PACKAGED = '1.0.0';

describe('PackagedRuntimeStager', () => {
    let fixture: RuntimeCatalogFixture;
    let packageRoot: string;
    let catalog: RuntimeCatalog;

    beforeEach(() => {
        fixture = makeRuntimeCatalogFixture();
        catalog = fixture.catalog;
        packageRoot = join(fixture.root, 'package');
        for (const directory of ['bin', 'runtime', 'knowledge']) mkdirSync(join(packageRoot, directory), {recursive: true});
        writeFileSync(join(packageRoot, 'bin', 'worker'), workerText(), {mode: 0o755});
        writeFileSync(join(packageRoot, 'unrelated.txt'), 'not a runtime asset');
        writeFileSync(join(packageRoot, 'knowledge', 'playbook.md'), '# playbook\n');
        writeFileSync(join(packageRoot, 'knowledge', 'manifest.json'), JSON.stringify(knowledgeManifest(PACKAGED)));
        packageRuntime();
    });
    afterEach(() => cleanupFixture(fixture.root));

    function packageRuntime(overrides: Partial<RuntimeManifestV1> = {}): void {
        writeFileSync(join(packageRoot, 'runtime', 'manifest.json'), JSON.stringify(runtimeManifest(PACKAGED, overrides)));
    }
    const ensure = (version: string): string => new PackagedRuntimeStager({catalog, packageRoot}).ensure(version);

    it('publishes only the declared packaged assets and the packaged knowledge', () => {
        const root = ensure(PACKAGED);
        expect(root).toBe(catalog.getRuntimeRoot(PACKAGED));
        expect(existsSync(join(root, 'bin', 'worker'))).toBeTrue();
        expect(existsSync(join(root, 'unrelated.txt'))).toBeFalse();
        expect(catalog.listInstalledKnowledge()).toEqual([PACKAGED]);
    });

    it('reuses an installed version without republishing it', () => {
        const inode = statSync(ensure(PACKAGED)).ino;
        rmSync(join(packageRoot, 'bin'), {recursive: true});
        expect(statSync(ensure(PACKAGED)).ino).toBe(inode);
    });

    it('stages missing knowledge beside an already installed runtime', () => {
        catalog.stageRuntime(PACKAGED, runtimeManifest(PACKAGED), fixture.source);
        ensure(PACKAGED);
        expect(catalog.listInstalledKnowledge()).toEqual([PACKAGED]);
    });

    it('resolves another version only when it is already installed', () => {
        expectCatalogError(() => ensure('2.0.0'), 'VERSION_NOT_INSTALLED');
        catalog.stageRuntime('2.0.0', runtimeManifest('2.0.0'), fixture.source);
        expect(ensure('2.0.0')).toBe(catalog.getRuntimeRoot('2.0.0'));
        expect(catalog.isRuntimeInstalled(PACKAGED)).toBeFalse();
    });

    it('recovers a publication interrupted before its rename', () => {
        const runtimes = join(fixture.root, 'data', 'runtimes');
        mkdirSync(runtimes, {recursive: true});
        writeFileSync(pendingPublicationPath(runtimes, PACKAGED), '');
        expect(ensure(PACKAGED)).toBe(catalog.getRuntimeRoot(PACKAGED));
    });

    it('accepts a version published by a concurrent init', () => {
        const other = catalog;
        class RacingCatalog extends RuntimeCatalog {
            override stageRuntime(version: string, manifest: RuntimeManifestV1, source: string): void {
                other.stageRuntime(version, manifest, source);
                super.stageRuntime(version, manifest, source);
            }
        }
        catalog = new RacingCatalog({dataRoot: () => join(fixture.root, 'data')});
        expect(ensure(PACKAGED)).toBe(other.getRuntimeRoot(PACKAGED));
    });

    it('publishes no runtime from missing, altered, or incompatible packaged bytes', () => {
        writeFileSync(join(packageRoot, 'bin', 'worker'), 'altered');
        expectCatalogError(() => ensure(PACKAGED), 'STAGING_VALIDATION_FAILED');
        rmSync(join(packageRoot, 'bin', 'worker'));
        expectCatalogError(() => ensure(PACKAGED), 'STAGING_VALIDATION_FAILED');
        packageRuntime({compatibleKnowledgeVersions: ['9.0.0']});
        expectCatalogError(() => ensure(PACKAGED), 'STAGING_VALIDATION_FAILED');
        expect(catalog.isRuntimeInstalled(PACKAGED)).toBeFalse();
    });
});
