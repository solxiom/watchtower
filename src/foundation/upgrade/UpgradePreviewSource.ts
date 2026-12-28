import {join} from 'node:path';
import {lstatSync, readFileSync} from 'node:fs';
import type {KnowledgeManifestV1, RuntimeManifestV1} from '../../contracts/runtimeKnowledgeManifests.js';
import {ManagedAssetsError, type InstallManifestV1} from '../../contracts/manifests.js';
import type {UpgradePlannerInput} from '../../contracts/upgrade.js';
import {createWatchtowerError} from '../../contracts/errors.js';
import {parseInstallManifest, RuntimeCatalog, parseKnowledgeManifest, parseRuntimeManifest} from '../runtime/index.js';
import {resolveLane, type LaneSelectionContext} from '../discovery/index.js';

export interface UpgradeSourceQuery extends LaneSelectionContext { readonly workspace?: string; readonly to?: string; }
export interface UpgradePreviewSourceOptions { readonly catalog?: RuntimeCatalog; }

export class UpgradePreviewSource {
    private readonly catalog: RuntimeCatalog;

    constructor(options: UpgradePreviewSourceOptions = {}) { this.catalog = options.catalog ?? new RuntimeCatalog(); }

    read(query: UpgradeSourceQuery): UpgradePlannerInput {
        const lane = resolveLane({cwd: query.workspace ?? query.cwd, lane: query.lane});
        const install = readInstall(lane.laneDir);
        const currentRoot = requiredRuntime(this.catalog, install.runtimeVersion);
        const targetVersion = query.to ?? install.runtimeVersion;
        const targetRoot = requiredRuntime(this.catalog, targetVersion);
        const targetRuntime = readRuntime(targetRoot);
        const knowledgeRoot = requiredKnowledge(this.catalog, resolveTargetKnowledgeVersion(this.catalog, install, targetRuntime));
        return {laneDir: lane.laneDir, laneSchemaVersion: lane.manifest.schemaVersion, currentInstall: install,
            targetRuntime, targetKnowledge: readKnowledge(knowledgeRoot),
            currentRuntimeRoot: currentRoot, targetRuntimeRoot: targetRoot};
    }
}

/** Bidirectional runtime/knowledge declarations may require a newer staged knowledge manifest on runtime-only bumps (REL-01 phase 10). */
function resolveTargetKnowledgeVersion(catalog: RuntimeCatalog, install: InstallManifestV1, targetRuntime: RuntimeManifestV1): string {
    const preferred = install.knowledgeVersion;
    if (knowledgeSupportsRuntime(catalog, preferred, targetRuntime)) return preferred;
    const installed = catalog.listInstalledKnowledge()
        .filter((version) => knowledgeSupportsRuntime(catalog, version, targetRuntime))
        .sort(compareVersions);
    const selected = installed.at(-1);
    if (selected === undefined) {
        throw createWatchtowerError('ERR_MISSING_DEPENDENCY', {
            operation: 'prepare upgrade preview', target: targetRuntime.runtimeVersion,
            remediation: 'Stage a knowledge version whose manifest declares compatibility with the target runtime, then rerun the upgrade preview.'
        });
    }
    return selected;
}

function knowledgeSupportsRuntime(catalog: RuntimeCatalog, knowledgeVersion: string, targetRuntime: RuntimeManifestV1): boolean {
    try {
        const knowledge = readKnowledge(catalog.getKnowledgeRoot(knowledgeVersion));
        return (knowledge.compatibleRuntimeVersions ?? []).includes(targetRuntime.runtimeVersion)
            && (targetRuntime.compatibleKnowledgeVersions ?? []).includes(knowledgeVersion);
    } catch {
        return false;
    }
}

function readInstall(laneDir: string) {
    const path = join(laneDir, 'install.json');
    try {
        if (!lstatSync(path).isFile()) throw new Error('not a regular file');
        return parseInstallManifest(JSON.parse(readFileSync(path, 'utf8')) as unknown);
    } catch (error) {
        if (error instanceof ManagedAssetsError) {
            throw createWatchtowerError('ERR_INVALID_LANE_CONFIG', {operation: 'read install manifest', target: path,
                remediation: 'Restore a schema-valid install.json for the selected lane.'});
        }
        throw createWatchtowerError('ERR_INVALID_LANE_CONFIG', {operation: 'read install manifest', target: path,
            remediation: 'Restore a schema-valid install.json for the selected lane.'});
    }
}

function requiredRuntime(catalog: RuntimeCatalog, version: string): string {
    try { return catalog.getRuntimeRoot(version); } catch { throw missing(version, 'runtime'); }
}

function requiredKnowledge(catalog: RuntimeCatalog, version: string): string {
    try { return catalog.getKnowledgeRoot(version); } catch { throw missing(version, 'knowledge'); }
}

function readRuntime(root: string): RuntimeManifestV1 {
    try { return parseRuntimeManifest(JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as unknown); }
    catch { throw missing(root, 'runtime manifest'); }
}

function readKnowledge(root: string): KnowledgeManifestV1 {
    try { return parseKnowledgeManifest(JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as unknown); }
    catch { throw missing(root, 'knowledge manifest'); }
}

function missing(target: string, kind: string) {
    return createWatchtowerError('ERR_MISSING_DEPENDENCY', {operation: 'prepare upgrade preview', target: target.slice(0, 200),
        remediation: `Install or restore the requested ${kind} before previewing this upgrade.`});
}

function compareVersions(left: string, right: string): number {
    const parse = (value: string): number[] => value.split('.').map((part) => Number.parseInt(part, 10));
    const a = parse(left);
    const b = parse(right);
    const length = Math.max(a.length, b.length);
    for (let index = 0; index < length; index += 1) {
        const delta = (a[index] ?? 0) - (b[index] ?? 0);
        if (delta !== 0) return delta;
    }
    return 0;
}
