/**
 * Single source of truth for the Usagii release version.
 *
 * The same SemVer string lives in seven files (root + three workspace `package.json`, `tauri.conf.json`,
 * `Cargo.toml` and the `usagii` entry of `Cargo.lock`). This CLI keeps them identical:
 *
 *   bun run version:bump <patch|minor|major|x.y.z>             rewrite all seven files
 *   bun run version:check [--tag vX.Y.Z] [--gt-latest-tag]     fail on any disagreement
 *
 * Edits are textual (one regex per file), so indentation, key order, comments and line endings are kept.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const TAG_RE = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const JSON_VERSION_RE = /("version"\s*:\s*")([^"]*)(")/;
const PACKAGE_HEADER_RE = /^\[package\]\s*$/m;
const NEXT_HEADER_RE = /^\[/m;
const SECTION_VERSION_RE = /^(version\s*=\s*")([^"]*)(")/m;
const SECTION_NAME_RE = /^name\s*=\s*"([^"]*)"/m;

export interface ManifestEntry {
  readonly label: string;
  readonly path: string;
  read(text: string): string | null;
  write(text: string, version: string): string;
}

export interface VersionRow {
  readonly label: string;
  readonly path: string;
  readonly version: string | null;
}

export interface CheckOptions {
  /** `vX.Y.Z` (or `X.Y.Z`): must equal the manifest version once a leading `v` is stripped. */
  readonly tag?: string;
  /** Highest existing `v*` tag version. `null` = no tag yet. `undefined` = skip the comparison. */
  readonly latestTag?: string | null;
}

export interface CheckResult {
  readonly ok: boolean;
  /** The reference (root `package.json`) version, even when other files disagree. */
  readonly version: string | null;
  readonly rows: readonly VersionRow[];
  readonly problems: readonly string[];
  readonly table: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function jsonEntry(label: string, path: string): ManifestEntry {
  const read = (text: string): string | null => {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && 'version' in parsed) {
      const value = (parsed as { version: unknown }).version;
      return typeof value === 'string' ? value : null;
    }
    return null;
  };
  return {
    label,
    path,
    read,
    write(text, version) {
      if (!JSON_VERSION_RE.test(text)) {
        throw new Error(`${path}: no "version" field to update`);
      }
      const next = text.replace(JSON_VERSION_RE, `$1${version}$3`);
      if (read(next) !== version) {
        throw new Error(`${path}: the top-level "version" was not the first "version" key`);
      }
      return next;
    },
  };
}

function packageSection(text: string): { start: number; end: number } | null {
  const header = PACKAGE_HEADER_RE.exec(text);
  if (!header) return null;
  const start = header.index + header[0].length;
  const next = NEXT_HEADER_RE.exec(text.slice(start));
  return { start, end: next ? start + next.index : text.length };
}

export function readCargoPackageName(text: string): string | null {
  const range = packageSection(text);
  if (!range) return null;
  return SECTION_NAME_RE.exec(text.slice(range.start, range.end))?.[1] ?? null;
}

function cargoTomlEntry(path: string): ManifestEntry {
  const read = (text: string): string | null => {
    const range = packageSection(text);
    if (!range) return null;
    return SECTION_VERSION_RE.exec(text.slice(range.start, range.end))?.[2] ?? null;
  };
  return {
    label: 'Cargo.toml [package]',
    path,
    read,
    write(text, version) {
      const range = packageSection(text);
      if (!range || !SECTION_VERSION_RE.test(text.slice(range.start, range.end))) {
        throw new Error(`${path}: no [package] version to update`);
      }
      const section = text
        .slice(range.start, range.end)
        .replace(SECTION_VERSION_RE, `$1${version}$3`);
      return text.slice(0, range.start) + section + text.slice(range.end);
    },
  };
}

function cargoLockEntry(path: string, packageName: string): ManifestEntry {
  const re = new RegExp(
    `(\\[\\[package\\]\\]\\r?\\nname = "${escapeRegExp(packageName)}"\\r?\\nversion = ")([^"]*)(")`,
  );
  return {
    label: 'Cargo.lock (usagii)',
    path,
    read: (text) => re.exec(text)?.[2] ?? null,
    write(text, version) {
      if (!re.test(text)) {
        throw new Error(`${path}: no "${packageName}" package entry to update`);
      }
      return text.replace(re, `$1${version}$3`);
    },
  };
}

/** The seven version carriers, root `package.json` first (it is the reference). */
export function manifestEntries(root: string): ManifestEntry[] {
  const tomlPath = join(root, 'src-tauri/Cargo.toml');
  const packageName =
    (existsSync(tomlPath) ? readCargoPackageName(readFileSync(tomlPath, 'utf8')) : null) ??
    'usagii';
  return [
    jsonEntry('package.json', 'package.json'),
    jsonEntry('@usagii/shared', 'packages/shared/package.json'),
    jsonEntry('@usagii/engine', 'packages/engine/package.json'),
    jsonEntry('@usagii/ui', 'packages/ui/package.json'),
    jsonEntry('tauri.conf.json', 'src-tauri/tauri.conf.json'),
    cargoTomlEntry('src-tauri/Cargo.toml'),
    cargoLockEntry('src-tauri/Cargo.lock', packageName),
  ];
}

export function readVersions(root: string): VersionRow[] {
  return manifestEntries(root).map((entry) => {
    const file = join(root, entry.path);
    let version: string | null = null;
    if (existsSync(file)) {
      try {
        version = entry.read(readFileSync(file, 'utf8'));
      } catch {
        version = null;
      }
    }
    return { label: entry.label, path: entry.path, version };
  });
}

function formatTable(rows: readonly VersionRow[], reference: string | null): string {
  const status = (row: VersionRow): string => {
    if (row.version === null) return 'MISSING';
    if (!SEMVER_RE.test(row.version)) return 'INVALID';
    return row.version === reference ? 'ok' : 'MISMATCH';
  };
  const pathWidth = Math.max(4, ...rows.map((row) => row.path.length));
  const versionWidth = Math.max(7, ...rows.map((row) => (row.version ?? '-').length));
  const line = (a: string, b: string, c: string): string =>
    `${a.padEnd(pathWidth)}  ${b.padEnd(versionWidth)}  ${c}`;
  return [
    line('file', 'version', 'status'),
    ...rows.map((row) => line(row.path, row.version ?? '-', status(row))),
  ].join('\n');
}

/** Highest `vX.Y.Z[-pre]` tag as a bare version, or `null` when there is none. */
export function latestTagVersion(tags: readonly string[]): string | null {
  let best: string | null = null;
  for (const tag of tags) {
    const version = TAG_RE.exec(tag.trim())?.[1];
    if (version !== undefined && (best === null || Bun.semver.order(version, best) > 0)) {
      best = version;
    }
  }
  return best;
}

export function checkVersions(root: string, options: CheckOptions): CheckResult {
  const rows = readVersions(root);
  const reference = rows[0]?.version ?? null;
  const problems: string[] = [];

  for (const row of rows) {
    if (row.version === null) {
      problems.push(`${row.path}: version is missing or the file is unreadable`);
    } else if (!SEMVER_RE.test(row.version)) {
      problems.push(`${row.path}: "${row.version}" is not strict SemVer (x.y.z[-pre])`);
    } else if (reference !== null && row.version !== reference) {
      problems.push(`${row.path}: ${row.version} differs from package.json (${reference})`);
    }
  }

  if (reference !== null && SEMVER_RE.test(reference)) {
    if (options.tag !== undefined) {
      const tagVersion = options.tag.replace(/^v/, '');
      if (!SEMVER_RE.test(tagVersion) || tagVersion !== reference) {
        problems.push(`tag "${options.tag}" does not match the manifest version ${reference}`);
      }
    }
    if (options.latestTag !== undefined && options.latestTag !== null) {
      if (Bun.semver.order(reference, options.latestTag) <= 0) {
        problems.push(
          `version ${reference} is not greater than the latest tag v${options.latestTag}; run "bun run version:bump" first`,
        );
      }
    }
  }

  return {
    ok: problems.length === 0,
    version: reference,
    rows,
    problems,
    table: formatTable(rows, reference),
  };
}

/** Next version for `patch`/`minor`/`major` (a pre-release suffix is dropped), or a validated explicit one. */
export function bumpVersion(current: string, kind: string): string {
  if (kind === 'patch' || kind === 'minor' || kind === 'major') {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(current);
    if (!match) throw new Error(`cannot bump "${current}": not SemVer`);
    const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const isPrerelease = current.includes('-');
    if (kind === 'major') return `${major + 1}.0.0`;
    if (kind === 'minor') return `${major}.${minor + 1}.0`;
    return isPrerelease ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch + 1}`;
  }
  if (!SEMVER_RE.test(kind)) {
    throw new Error(`"${kind}" is not patch, minor, major or a strict SemVer (x.y.z[-pre])`);
  }
  return kind;
}

/** Writes `version` into every manifest and returns the paths it changed. */
export function applyBump(root: string, version: string): string[] {
  if (!SEMVER_RE.test(version)) {
    throw new Error(`"${version}" is not strict SemVer`);
  }
  const entries = manifestEntries(root);
  const pending = entries.map((entry) => {
    const file = join(root, entry.path);
    if (!existsSync(file)) throw new Error(`${entry.path}: file not found`);
    return { entry, file, next: entry.write(readFileSync(file, 'utf8'), version) };
  });
  for (const { file, next } of pending) {
    writeFileSync(file, next, 'utf8');
  }
  return pending.map(({ entry }) => entry.path);
}

export interface CliContext {
  readonly root: string;
  readonly listTags: () => string[];
  readonly log: (line: string) => void;
}

function takeValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${flag} needs a value`);
  }
  return value;
}

export function runCli(argv: readonly string[], context: CliContext): number {
  const args = argv.filter((arg) => arg !== '--');
  const [command, ...rest] = args;
  try {
    if (command === 'check') {
      const tag = takeValue(rest, '--tag');
      const latestTag = rest.includes('--gt-latest-tag')
        ? latestTagVersion(context.listTags())
        : undefined;
      const result = checkVersions(context.root, { tag, latestTag });
      if (!result.ok) {
        context.log(result.table);
        for (const problem of result.problems) context.log(`error: ${problem}`);
        return 1;
      }
      context.log(`version ${result.version}: all ${result.rows.length} manifests agree`);
      return 0;
    }
    if (command === 'bump') {
      const kind = rest[0];
      if (kind === undefined) {
        context.log('usage: version bump <patch|minor|major|x.y.z>');
        return 1;
      }
      const state = checkVersions(context.root, {});
      const isRelative = kind === 'patch' || kind === 'minor' || kind === 'major';
      if (isRelative && !state.ok) {
        context.log(state.table);
        context.log('error: manifests disagree; fix them first or bump to an explicit x.y.z');
        return 1;
      }
      const current = state.version ?? '0.0.0';
      const next = bumpVersion(current, kind);
      if (state.ok && next === current) {
        context.log(`error: already at ${current}`);
        return 1;
      }
      const changed = applyBump(context.root, next);
      context.log(`${current} -> ${next}`);
      for (const path of changed) context.log(`  updated ${path}`);
      return 0;
    }
    context.log(
      'usage: version <check [--tag vX.Y.Z] [--gt-latest-tag] | bump <patch|minor|major|x.y.z>>',
    );
    return 1;
  } catch (error) {
    context.log(`error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

function listGitTags(root: string): string[] {
  const result = Bun.spawnSync(['git', 'tag', '--list', 'v*'], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode !== 0) {
    throw new Error(`git tag --list failed: ${result.stderr.toString().trim()}`);
  }
  return result.stdout
    .toString()
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  process.exit(
    runCli(process.argv.slice(2), {
      root,
      listTags: () => listGitTags(root),
      log: (line) => console.log(line),
    }),
  );
}
