import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ICON_MANIFEST, manifestAssetFiles } from '../src/assets/provider-icons/manifest';
import { renderProvenance } from '../src/assets/provider-icons/provenance';
import { HARNESS_ICON_CATALOG } from '../src/lib/harness-icon-catalog';
import {
  PROVIDER_ICON_CATALOG,
  providerColorIconUrl,
  providerIconUrl,
  resolveIconAssetUrl,
} from '../src/lib/provider-icon-catalog';

const ASSET_DIR = fileURLToPath(new URL('../src/assets/provider-icons/', import.meta.url));

function svgFilesOnDisk(): string[] {
  return readdirSync(ASSET_DIR)
    .filter((file) => file.endsWith('.svg'))
    .sort();
}

describe('provider icon manifest', () => {
  test('every .svg on disk has a manifest entry and every manifest file exists on disk', () => {
    expect([...manifestAssetFiles()].sort()).toEqual(svgFilesOnDisk());
  });

  test('ids are unique per kind and harness aliases never shadow a harness id', () => {
    for (const kind of ['provider', 'harness'] as const) {
      const ids = ICON_MANIFEST.filter((entry) => entry.kind === kind).map((entry) => entry.id);
      expect(new Set(ids).size, `${kind} ids`).toBe(ids.length);
    }
    const harnessIds = new Set(
      ICON_MANIFEST.filter((entry) => entry.kind === 'harness').map((entry) => entry.id),
    );
    const aliases = ICON_MANIFEST.flatMap((entry) => entry.aliases ?? []);
    expect(new Set(aliases).size).toBe(aliases.length);
    for (const alias of aliases) expect(harnessIds.has(alias), alias).toBe(false);
  });

  test('a file shared by several entries always comes from one upstream', () => {
    const upstreamByFile = new Map<string, string>();
    for (const entry of ICON_MANIFEST) {
      for (const file of [entry.file, entry.colorFile]) {
        if (!file) continue;
        const seen = upstreamByFile.get(file);
        if (seen) expect(entry.upstream.repo, file).toBe(seen);
        else upstreamByFile.set(file, entry.upstream.repo);
      }
    }
  });

  test('PROVENANCE.md matches the manifest (run `bun scripts/gen-icon-provenance.ts`)', () => {
    const onDisk = readFileSync(`${ASSET_DIR}PROVENANCE.md`, 'utf8').replace(/\r\n/g, '\n');
    expect(onDisk).toBe(renderProvenance());
  });

  test('catalogs are derived from the manifest', () => {
    for (const entry of ICON_MANIFEST) {
      const catalog = entry.kind === 'provider' ? PROVIDER_ICON_CATALOG : HARNESS_ICON_CATALOG;
      expect(catalog[entry.id]?.assetPath, entry.id).toBe(entry.file);
      expect(catalog[entry.id]?.tint, entry.id).toBe(entry.tint);
    }
  });

  test('every manifest asset resolves to a bundled URL', () => {
    for (const file of manifestAssetFiles()) {
      expect(resolveIconAssetUrl(file), file).toBeString();
    }
    for (const entry of Object.values(PROVIDER_ICON_CATALOG)) {
      expect(providerIconUrl(entry)).toEndWith(entry.assetPath);
      if (entry.colorAssetPath) expect(providerColorIconUrl(entry)).toEndWith(entry.colorAssetPath);
    }
    expect(() => resolveIconAssetUrl('missing.svg')).toThrow();
    expect(() => resolveIconAssetUrl('constructor')).toThrow();
  });
});
