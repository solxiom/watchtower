/**
 * First-use staging of the runtime and knowledge versions shipped inside the
 * installed Watchtower package (`docs/spec/v1.md` §7.1, §11.1 step 10).
 *
 * Only the exact packaged version can be staged; any other version must already
 * be installed. The catalog stays the sole publication and integrity boundary:
 * this module selects the packaged bytes and hands them over, so a missing or
 * altered asset is refused there before anything is published.
 */
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import type {KnowledgeManifestV1, RuntimeManifestV1} from '../../../contracts/runtimeKnowledgeManifests.js';
import {RuntimeCatalogError} from '../../../contracts/runtimeCatalog.js';
import {authorizePath, resolvePackageRoot} from '../../paths/index.js';
import {RuntimeCatalog} from '../catalog/index.js';
import {RuntimeKnowledgeManifestValidator} from '../knowledge/index.js';

export interface PackagedRuntimeStagerOptions {
    readonly catalog?: RuntimeCatalog;
    readonly packageRoot?: string;
}

export class PackagedRuntimeStager {
    private readonly catalog: RuntimeCatalog;
    private readonly packageRoot: () => string;
    private readonly validator = new RuntimeKnowledgeManifestValidator();

    constructor(options: PackagedRuntimeStagerOptions = {}) {
        this.catalog = options.catalog ?? new RuntimeCatalog();
        this.packageRoot = () => options.packageRoot ?? resolvePackageRoot();
    }

    /** Returns the immutable root for `version`, publishing the packaged version and its knowledge when absent. */
    ensure(version: string): string {
        const packageRoot = this.packageRoot();
        const runtime = this.read(packageRoot, 'runtime', (value) => this.validator.validateRuntime(value));
        if (runtime.runtimeVersion !== version) return this.catalog.getRuntimeRoot(version);
        const knowledge = this.read(packageRoot, 'knowledge', (value) => this.validator.validateKnowledge(value));
        if (!this.validator.verifyCompatibility(runtime, knowledge).ok) {
            throw invalid(version, 'The packaged runtime and knowledge versions are not mutually compatible.');
        }
        const knowledgeVersion = knowledge.knowledgeVersion;
        installOnce(() => this.catalog.getKnowledgeRoot(knowledgeVersion),
            () => this.catalog.stageKnowledge(knowledgeVersion, knowledge, join(packageRoot, 'knowledge')));
        return installOnce(() => this.catalog.getRuntimeRoot(version), () => this.stageRuntime(packageRoot, runtime));
    }

    /** Runtime assets are package-root-relative, so only the declared files are gathered into one source tree. */
    private stageRuntime(packageRoot: string, manifest: RuntimeManifestV1): void {
        const source = mkdtempSync(join(tmpdir(), 'wt-runtime-source-'));
        try {
            for (const asset of manifest.assets) copyAsset(packageRoot, source, asset.path);
            this.catalog.stageRuntime(manifest.runtimeVersion, manifest, source);
        } finally {
            rmSync(source, {recursive: true, force: true});
        }
    }

    private read<T extends RuntimeManifestV1 | KnowledgeManifestV1>(
        packageRoot: string, kind: 'runtime' | 'knowledge', parse: (value: unknown) => T
    ): T {
        try {
            return parse(JSON.parse(readFileSync(join(packageRoot, kind, 'manifest.json'), 'utf8')) as unknown);
        } catch (error) {
            throw invalid(kind, `The packaged ${kind} manifest is unusable: ${message(error)}`);
        }
    }
}

/**
 * An installed version is never restaged. A pending publication left by an
 * interrupted stage is settled by the catalog's own recovery, and losing a
 * publication race to another init is success once the winner validates.
 */
function installOnce(installedRoot: () => string, stage: () => void): string {
    try {
        return installedRoot();
    } catch (error) {
        if (!hasReason(error, 'VERSION_NOT_INSTALLED') && !hasReason(error, 'STAGING_IO_ERROR')) throw error;
    }
    try {
        stage();
    } catch (error) {
        if (!hasReason(error, 'VERSION_ALREADY_INSTALLED')) throw error;
    }
    return installedRoot();
}

function copyAsset(packageRoot: string, source: string, path: string): void {
    const target = join(source, path);
    try {
        mkdirSync(dirname(target), {recursive: true});
        copyFileSync(authorizePath(packageRoot, path), target);
    } catch (error) {
        throw invalid(path, `A declared runtime asset is missing from the package: ${message(error)}`);
    }
}

function hasReason(error: unknown, reason: RuntimeCatalogError['reason']): boolean {
    return error instanceof RuntimeCatalogError && error.reason === reason;
}

function invalid(subject: string, detail: string): RuntimeCatalogError {
    return new RuntimeCatalogError('STAGING_VALIDATION_FAILED', subject, detail);
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : 'unknown error';
}
