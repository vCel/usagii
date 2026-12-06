import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  applyBump,
  bumpVersion,
  checkVersions,
  latestTagVersion,
  readVersions,
  runCli,
} from './version';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const jsonManifest = (name: string, version: string): string =>
  `{\n    "name": "${name}",\n    "version": "${version}",\n    "private": true\n}\n`;

const tauriConf = (version: string): string =>
  `{\n  "productName": "Usagii",\n  "version": "${version}",\n  "bundle": { "targets": ["nsis"] }\n}\n`;

const cargoToml = (version: string): string =>
  `[package]\nname = "usagii"\nversion = "${version}"\nedition = "2021"\n\n[dependencies]\nserde = { version = "1.0.0" }\n`;

const cargoLock = (version: string): string =>
  `version = 4\n\n[[package]]\nname = "serde"\nversion = "1.0.0"\n\n[[package]]\nname = "usagii"\nversion = "${version}"\ndependencies = [\n "serde",\n]\n`;

interface Versions {
  root?: string;
  shared?: string;
  engine?: string;
  ui?: string;
  tauri?: string;
  cargo?: string;
  lock?: string;
}

function fixture(versions: Versions = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'usagii-version-'));
  tempDirs.push(root);
  const base = '1.2.3';
  const files: Record<string, string> = {
    'package.json': jsonManifest('usagii', versions.root ?? base),
    'packages/shared/package.json': jsonManifest('@usagii/shared', versions.shared ?? base),
    'packages/engine/package.json': jsonManifest('@usagii/engine', versions.engine ?? base),
    'packages/ui/package.json': jsonManifest('@usagii/ui', versions.ui ?? base),
    'src-tauri/tauri.conf.json': tauriConf(versions.tauri ?? base),
    'src-tauri/Cargo.toml': cargoToml(versions.cargo ?? base),
    'src-tauri/Cargo.lock': cargoLock(versions.lock ?? base),
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  return root;
}

const read = (root: string, rel: string): string => readFileSync(join(root, rel), 'utf8');

describe('bumpVersion', () => {
  test('patch, minor and major increment the right part and reset the lower ones', () => {
    expect(bumpVersion('1.2.3', 'patch')).toBe('1.2.4');
    expect(bumpVersion('1.2.3', 'minor')).toBe('1.3.0');
    expect(bumpVersion('1.2.3', 'major')).toBe('2.0.0');
    expect(bumpVersion('0.9.9', 'minor')).toBe('0.10.0');
  });

  test('a relative bump of a pre-release drops the suffix instead of keeping it', () => {
    expect(bumpVersion('1.2.3-rc.1', 'patch')).toBe('1.2.3');
    expect(bumpVersion('1.2.3-rc.1', 'minor')).toBe('1.3.0');
  });

  test('an explicit version is validated and returned as-is', () => {
    expect(bumpVersion('1.2.3', '2.0.0-beta.1')).toBe('2.0.0-beta.1');
    expect(() => bumpVersion('1.2.3', '1.2')).toThrow();
    expect(() => bumpVersion('1.2.3', 'v1.2.4')).toThrow();
    expect(() => bumpVersion('1.2.3', 'banana')).toThrow();
  });
});

describe('readVersions / checkVersions', () => {
  test('reads all seven manifests and passes when they agree', () => {
    const root = fixture();
    const rows = readVersions(root);
    expect(rows).toHaveLength(7);
    expect(rows.every((row) => row.version === '1.2.3')).toBe(true);
    const result = checkVersions(root, {});
    expect(result.ok).toBe(true);
    expect(result.version).toBe('1.2.3');
    expect(result.problems).toEqual([]);
  });

  test('fails with a mismatch table naming the file that disagrees', () => {
    const root = fixture({ engine: '1.2.4' });
    const result = checkVersions(root, {});
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('packages/engine/package.json');
    expect(result.table).toContain('1.2.4');
    expect(result.table).toContain('MISMATCH');
  });

  test('Cargo.lock out of sync with Cargo.toml is a mismatch too', () => {
    const result = checkVersions(fixture({ lock: '1.2.2' }), {});
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('Cargo.lock');
  });

  test('rejects non-SemVer and missing versions', () => {
    const bad = fixture({ root: '1.2', shared: '1.2', engine: '1.2', ui: '1.2' });
    expect(checkVersions(bad, {}).ok).toBe(false);
    const missing = fixture();
    rmSync(join(missing, 'src-tauri/tauri.conf.json'));
    const result = checkVersions(missing, {});
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('src-tauri/tauri.conf.json');
  });

  test('--tag must equal the manifest version once the leading v is stripped', () => {
    const root = fixture();
    expect(checkVersions(root, { tag: 'v1.2.3' }).ok).toBe(true);
    expect(checkVersions(root, { tag: '1.2.3' }).ok).toBe(true);
    expect(checkVersions(root, { tag: 'v1.2.4' }).ok).toBe(false);
    expect(checkVersions(root, { tag: 'v1.2.3-rc.1' }).ok).toBe(false);
    expect(checkVersions(root, { tag: 'release-1' }).ok).toBe(false);
  });

  test('--gt-latest-tag requires a version strictly greater than the highest v* tag', () => {
    const root = fixture({
      root: '0.10.0',
      shared: '0.10.0',
      engine: '0.10.0',
      ui: '0.10.0',
      tauri: '0.10.0',
      cargo: '0.10.0',
      lock: '0.10.0',
    });
    expect(checkVersions(root, { latestTag: '0.9.0' }).ok).toBe(true);
    expect(checkVersions(root, { latestTag: '0.10.0' }).ok).toBe(false);
    expect(checkVersions(root, { latestTag: '0.11.0' }).ok).toBe(false);
    expect(checkVersions(root, { latestTag: '0.10.0-rc.1' }).ok).toBe(true);
    // No tag yet: the first release is always allowed.
    expect(checkVersions(root, { latestTag: null }).ok).toBe(true);
  });
});

describe('latestTagVersion', () => {
  test('picks the highest SemVer tag numerically and ignores everything else', () => {
    expect(latestTagVersion(['v0.9.0', 'v0.10.0', 'v0.2.0'])).toBe('0.10.0');
    expect(latestTagVersion(['v1.0.0-rc.1', 'v1.0.0'])).toBe('1.0.0');
    expect(latestTagVersion(['vnext', 'v1.2', 'nightly', 'release-3'])).toBeNull();
    expect(latestTagVersion([])).toBeNull();
  });
});

describe('applyBump', () => {
  test('writes every manifest, keeps formatting, and only touches the usagii lock entry', () => {
    const root = fixture();
    const before = {
      pkg: read(root, 'package.json'),
      toml: read(root, 'src-tauri/Cargo.toml'),
      lock: read(root, 'src-tauri/Cargo.lock'),
    };
    const changed = applyBump(root, '1.3.0');
    expect(changed).toHaveLength(7);
    expect(checkVersions(root, {}).version).toBe('1.3.0');

    // Only the version string differs: indentation, key order and trailing newline are preserved.
    expect(read(root, 'package.json')).toBe(before.pkg.replace('"1.2.3"', '"1.3.0"'));
    expect(read(root, 'src-tauri/Cargo.toml')).toBe(
      before.toml.replace(
        'name = "usagii"\nversion = "1.2.3"',
        'name = "usagii"\nversion = "1.3.0"',
      ),
    );
    // Dependency `version = "1.0.0"` fields and the unrelated serde lock entry are untouched.
    expect(read(root, 'src-tauri/Cargo.toml')).toContain('serde = { version = "1.0.0" }');
    const lock = read(root, 'src-tauri/Cargo.lock');
    expect(lock).toContain('name = "serde"\nversion = "1.0.0"');
    expect(lock).toBe(
      before.lock.replace(
        'name = "usagii"\nversion = "1.2.3"',
        'name = "usagii"\nversion = "1.3.0"',
      ),
    );
  });

  test('preserves CRLF line endings in Cargo files', () => {
    const root = fixture();
    const tomlPath = join(root, 'src-tauri/Cargo.toml');
    const lockPath = join(root, 'src-tauri/Cargo.lock');
    writeFileSync(tomlPath, readFileSync(tomlPath, 'utf8').replace(/\n/g, '\r\n'), 'utf8');
    writeFileSync(lockPath, readFileSync(lockPath, 'utf8').replace(/\n/g, '\r\n'), 'utf8');
    applyBump(root, '2.0.0');
    expect(checkVersions(root, {}).ok).toBe(true);
    expect(readFileSync(tomlPath, 'utf8')).toContain('\r\n');
    expect(readFileSync(lockPath, 'utf8')).toContain('\r\n');
  });
});

describe('runCli', () => {
  const collect = () => {
    const lines: string[] = [];
    return { lines, log: (line: string) => lines.push(line) };
  };

  test('check exits 0 when in sync and 1 on a mismatch, ignoring a lone --', () => {
    const ok = collect();
    expect(runCli(['check', '--'], { root: fixture(), listTags: () => [], log: ok.log })).toBe(0);
    const bad = collect();
    expect(
      runCli(['check'], { root: fixture({ ui: '9.9.9' }), listTags: () => [], log: bad.log }),
    ).toBe(1);
    expect(bad.lines.join('\n')).toContain('MISMATCH');
  });

  test('check --tag and --gt-latest-tag use the injected tag list', () => {
    const root = fixture();
    const ctx = (tags: string[]) => ({ root, listTags: () => tags, log: collect().log });
    expect(runCli(['check', '--tag', 'v1.2.3'], ctx([]))).toBe(0);
    expect(runCli(['check', '--tag', 'v1.2.4'], ctx([]))).toBe(1);
    expect(runCli(['check', '--gt-latest-tag'], ctx(['v1.2.2']))).toBe(0);
    expect(runCli(['check', '--gt-latest-tag'], ctx(['v1.2.3']))).toBe(1);
    expect(runCli(['check', '--gt-latest-tag'], ctx([]))).toBe(0);
  });

  test('bump writes the new version, and refuses a no-op, unknown input and an out-of-sync tree', () => {
    const root = fixture();
    const base = { listTags: () => [], log: collect().log };
    expect(runCli(['bump', 'patch'], { root, ...base })).toBe(0);
    expect(checkVersions(root, {}).version).toBe('1.2.4');
    expect(runCli(['bump', '1.2.4'], { root, ...base })).toBe(1);
    expect(runCli(['bump', 'banana'], { root, ...base })).toBe(1);
    expect(runCli(['bump'], { root, ...base })).toBe(1);
    expect(runCli(['frobnicate'], { root, ...base })).toBe(1);

    const drifted = fixture({ engine: '1.2.4' });
    expect(runCli(['bump', 'patch'], { root: drifted, ...base })).toBe(1);
    // An explicit version repairs a drifted tree.
    expect(runCli(['bump', '1.3.0'], { root: drifted, ...base })).toBe(0);
    expect(checkVersions(drifted, {}).ok).toBe(true);
  });
});
