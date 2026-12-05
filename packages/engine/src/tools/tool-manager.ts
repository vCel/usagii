import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import {
  BUILTIN_OPTIONAL_TOOLS,
  type OptionalToolSpec,
  optionalToolSpecSchema,
} from '@usagii/shared';
import { z } from 'zod';
import { isPathContainedWithin } from '../browser/playwright-driver';
import {
  createInstalledToolsStore,
  type InstalledToolRow,
  type InstalledToolsStore,
} from '../db/installed-tools-store';
import { NATIVE_RUNTIME_LOCK } from './native-runtime-lock';

export interface ToolCommandOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface InstalledToolMetadataStore {
  getTool(toolId: string): Promise<InstalledToolRow | null> | InstalledToolRow | null;
  upsertTool(spec: OptionalToolSpec, installDir: string): Promise<void> | void;
}

export interface ToolManagerOptions {
  readonly db?: Database;
  readonly store?: InstalledToolMetadataStore;
  readonly toolsRootDir?: string;
  readonly bunPath?: string;
  readonly installTimeoutMs?: number;
  readonly catalog?: Readonly<Record<string, OptionalToolSpec>>;
  readonly runCommand?: (
    cmd: readonly string[],
    cwd: string,
    timeoutMs: number,
  ) => Promise<ToolCommandOutput>;
  readonly now?: () => number;
}

export interface ToolProbeOptions {
  readonly workspaceDir?: string;
  readonly trustWorkspace?: boolean;
}

const DEFAULT_INSTALL_TIMEOUT_MS = 120_000;

export const pinnedToolLockSchema = z.strictObject({
  version: z.string().min(1),
  packageName: z.string().min(1).optional(),
  binary: z.string().min(1).optional(),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/i)
    .optional(),
  installStrategy: z.enum(['bun_add_ignore_scripts']).optional(),
});

export const fallbackCliLockSchema = z.strictObject({
  minVersion: z.string().min(1),
  binary: z.string().min(1),
});

export const nativeRuntimeLockSchema = z.strictObject({
  schemaVersion: z.literal(1),
  tools: z.record(z.string(), pinnedToolLockSchema),
  fallbackClis: z.record(z.string(), fallbackCliLockSchema),
});

export type PinnedToolLock = z.infer<typeof pinnedToolLockSchema>;
export type NativeRuntimeLock = z.infer<typeof nativeRuntimeLockSchema>;

/**
 * @primitive loadNativeRuntimeLock
 * @invariants Zod-validates the lock on demand (never at startup). Without `lockPath` it parses the
 * embedded `NATIVE_RUNTIME_LOCK`, so it works inside the compiled engine binary.
 * @consumers `getPinnedToolLock`, `ToolManager.getPinnedLockEntry`
 */
export function loadNativeRuntimeLock(lockPath?: string): NativeRuntimeLock {
  const raw: unknown = lockPath ? JSON.parse(readFileSync(lockPath, 'utf8')) : NATIVE_RUNTIME_LOCK;
  return nativeRuntimeLockSchema.parse(raw);
}

/**
 * @primitive getPinnedToolLock
 * @invariants Returns the pinned entry for `toolId` or `null`; throws only on an invalid lock.
 * @consumers `ToolManager.getPinnedLockEntry`
 */
export function getPinnedToolLock(toolId: string, lockPath?: string): PinnedToolLock | null {
  const lock = loadNativeRuntimeLock(lockPath);
  return lock.tools[toolId] ?? null;
}

/**
 * @primitive verifyFileSha256
 * @invariants Case-insensitive hex compare; `false` for a missing file. Only for binaries usagii
 * downloads itself, never PATH-resolved user binaries.
 * @consumers future pinned-binary installer (ripgrep), tests
 */
export function verifyFileSha256(filePath: string, expectedSha256: string): boolean {
  if (!existsSync(filePath)) return false;
  const bytes = readFileSync(filePath);
  const actual = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  return actual.toLowerCase() === expectedSha256.toLowerCase();
}

/** File name of the sticky tools-root marker under `%LOCALAPPDATA%\usagii`. */
export const TOOLS_ROOT_MARKER_FILE = 'tools-root.json';

const toolsRootMarkerSchema = z.object({
  path: z.string().min(1),
  reason: z.string().optional(),
});

/**
 * A marker path is honored only when it is absolute and, after resolving both it and
 * `localAppData` with `realpath` (symlinks/junctions followed), lies inside `localAppData`
 * (case-insensitive on Windows). A realpath failure or anything outside is untrusted.
 */
function isTrustedToolsRoot(
  candidate: string,
  localAppData: string,
  realpath: (path: string) => string,
): boolean {
  if (!isAbsolute(candidate) || !isAbsolute(localAppData)) return false;
  let realCandidate: string;
  let realRoot: string;
  try {
    realCandidate = realpath(resolve(candidate));
    realRoot = realpath(resolve(localAppData));
  } catch {
    return false;
  }
  const fold = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path);
  const inside = relative(fold(realRoot), fold(realCandidate));
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside);
}

/** Filesystem seams for {@link resolveDefaultToolsRootDir} (tests inject fakes). */
export interface ToolsRootPorts {
  readonly exists?: (path: string) => boolean;
  /** Canonical path with symlinks/junctions resolved; throws for a missing path. */
  readonly realpath?: (path: string) => string;
  readonly readFile?: (path: string) => string;
  readonly writeFile?: (path: string, content: string) => void;
  readonly mkdir?: (path: string, options: { recursive: true }) => void;
  readonly log?: (message: string) => void;
}

/**
 * @primitive resolveDefaultToolsRootDir
 * @invariants Resolution order: (1) the sticky marker `%LOCALAPPDATA%\usagii\tools-root.json`, when
 * its `path` is absolute, lies under `%LOCALAPPDATA%` after `realpath` of both (so a junction or
 * symlink under `%LOCALAPPDATA%` pointing outside is rejected; a realpath failure is untrusted) and
 * still exists (other paths are ignored as untrusted); (2) the legacy `%LOCALAPPDATA%\uraura\tools` when `usagii\tools` is absent
 * and the legacy dir exists — this pick is persisted to the marker best-effort (write errors are
 * logged, never thrown) so it never flips silently if `usagii\tools` later appears; (3) otherwise
 * `%LOCALAPPDATA%\usagii\tools` (no marker). Tool dirs are never moved: venvs/shims hold absolute paths.
 * @consumers `ToolManager` (default `toolsRootDir`), `packages/engine/test/tool-manager-root.test.ts`
 */
export function resolveDefaultToolsRootDir(
  env: Record<string, string | undefined> = process.env,
  {
    exists = existsSync,
    realpath = (path: string) => realpathSync.native(path),
    readFile = (path: string) => readFileSync(path, 'utf8'),
    writeFile = (path: string, content: string) => writeFileSync(path, content, 'utf8'),
    mkdir = (path: string, options: { recursive: true }) => {
      mkdirSync(path, options);
    },
    log = (message: string) => console.error(message),
  }: ToolsRootPorts = {},
): string {
  const localAppData = env.LOCALAPPDATA?.trim() || join(homedir(), 'AppData', 'Local');
  const appDir = join(localAppData, 'usagii');
  const markerPath = join(appDir, TOOLS_ROOT_MARKER_FILE);
  const nextDir = join(appDir, 'tools');
  const legacyDir = join(localAppData, 'uraura', 'tools');

  try {
    if (exists(markerPath)) {
      const marker = toolsRootMarkerSchema.safeParse(JSON.parse(readFile(markerPath)));
      if (
        marker.success &&
        isTrustedToolsRoot(marker.data.path, localAppData, realpath) &&
        exists(marker.data.path)
      ) {
        return marker.data.path;
      }
    }
  } catch {
    // Unreadable/corrupt marker: fall through to the default resolution.
  }

  if (!exists(nextDir) && exists(legacyDir)) {
    try {
      mkdir(appDir, { recursive: true });
      writeFile(
        markerPath,
        `${JSON.stringify({ path: legacyDir, reason: 'legacy-uraura' }, null, 2)}\n`,
      );
    } catch (error) {
      log(
        `usagii-engine: could not persist tools root marker ${markerPath}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return legacyDir;
  }
  return nextDir;
}

function resolveBunExecutable(explicitBunPath?: string): string | null {
  if (explicitBunPath) return explicitBunPath;
  if (typeof Bun !== 'undefined' && typeof Bun.which === 'function') {
    const found = Bun.which('bun');
    if (found) return found;
  }
  return null;
}

async function defaultRunInstallCommand(
  cmd: readonly string[],
  cwd: string,
  timeoutMs: number,
): Promise<ToolCommandOutput> {
  const proc = Bun.spawn([...cmd], { cwd, stdout: 'pipe', stderr: 'pipe' });
  const stdoutPromise = new Response(proc.stdout).text();
  const stderrPromise = new Response(proc.stderr).text();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
      reject(new Error(`Tool installation timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    const [exitCode, stdout, stderr] = await Promise.race([
      Promise.all([proc.exited, stdoutPromise, stderrPromise]),
      timeoutPromise,
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    if (timer) clearTimeout(timer);
    if (!timedOut) {
      await Promise.allSettled([stdoutPromise, stderrPromise]);
    }
  }
}

function resolvePackageFromDir(packageRoot: string): { version: string; entryPath: string } | null {
  const pkgJsonPath = join(packageRoot, 'package.json');
  if (!existsSync(pkgJsonPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
      version?: string;
      main?: string;
    };
    const version =
      typeof raw.version === 'string' && raw.version.length > 0 ? raw.version : '0.0.0';
    const relMain = typeof raw.main === 'string' && raw.main.length > 0 ? raw.main : 'index.js';
    const candidate = resolve(packageRoot, relMain);
    const entryPath = existsSync(candidate) ? candidate : resolve(packageRoot, 'index.js');
    if (!existsSync(entryPath) || !isPathContainedWithin(packageRoot, entryPath)) {
      return null;
    }
    return { version, entryPath };
  } catch {
    return null;
  }
}

/**
 * @primitive ToolManager
 * @invariants
 * - Never probes the filesystem or spawns package managers during construction / app startup (`wasProbed()` stays `false` until `probe()` is called).
 * - Resolves Bun strictly via `Bun.which('bun')` (never falls back to compiled `usagii-engine.exe` `process.execPath`), installs pinned versions via `bun add <id>@<version> --ignore-scripts` with a `120s` timeout and in-flight deduplication, and NEVER invokes `playwright install` (0 MB browser binaries downloaded).
 * - Enforces symlink-resolved `isPathContainedWithin` checks for every entry path and gates workspace `node_modules` resolution behind `trustWorkspace === true`.
 * - Persists installation metadata in SQLite `installed_tools` via a single `InstalledToolsStore` contract and guards async cache updates with a per-tool mutation generation counter so concurrent `probe()` calls never overwrite `install()`.
 * @consumers BrowserAutomationDriver (`PlaywrightCdpDriver`), `OptionalToolsService`, `getGatedBrowserToolSchemas`, `runWithJitInstallGate`, `launchPinnedChromiumTarget`
 */
export class ToolManager {
  /** Probe a packaged parser asset only on demand; missing or unreadable assets fall back. */
  static async readParserWasm(path: string): Promise<Uint8Array | null> {
    try {
      return await readFile(path);
    } catch {
      return null;
    }
  }

  static resolveRipgrep(): string | null {
    return Bun.which('rg');
  }
  private readonly dbStore?: InstalledToolsStore;
  private readonly store?: InstalledToolMetadataStore;
  private readonly toolsRootDir: string;
  private readonly explicitBunPath?: string;
  private readonly installTimeoutMs: number;
  private readonly catalog: Readonly<Record<string, OptionalToolSpec>>;
  private readonly runCommand: (
    cmd: readonly string[],
    cwd: string,
    timeoutMs: number,
  ) => Promise<ToolCommandOutput>;
  private readonly now: () => number;
  private readonly cache = new Map<string, OptionalToolSpec>();
  private readonly probedIds = new Set<string>();
  private readonly inFlightInstalls = new Map<string, Promise<OptionalToolSpec>>();
  private readonly mutationGen = new Map<string, number>();

  constructor(options: ToolManagerOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.dbStore = options.db ? createInstalledToolsStore(options.db, this.now) : undefined;
    this.store = options.store;
    this.toolsRootDir = options.toolsRootDir ?? resolveDefaultToolsRootDir();
    this.explicitBunPath = options.bunPath;
    this.installTimeoutMs = options.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS;
    this.catalog = options.catalog ?? BUILTIN_OPTIONAL_TOOLS;
    this.runCommand = options.runCommand ?? defaultRunInstallCommand;
  }

  getToolsRootDir(): string {
    return this.toolsRootDir;
  }

  getToolInstallDir(toolId: string): string {
    return join(this.toolsRootDir, toolId);
  }

  wasProbed(toolId: string): boolean {
    return this.probedIds.has(toolId);
  }

  /**
   * @primitive ToolManager.getPinnedLockEntry
   * @invariants Lazily reads the pinned entry without probing disk/PATH; never throws (`null` on
   * a missing entry or invalid lock).
   * @consumers `ToolManager.performInstall` (install pin), tests
   */
  getPinnedLockEntry(toolId: string, lockPath?: string): PinnedToolLock | null {
    try {
      return getPinnedToolLock(toolId, lockPath);
    } catch {
      return null;
    }
  }

  /** Returns the current in-memory spec without triggering disk I/O or subprocess probing. */
  getCachedSpec(toolId: string): OptionalToolSpec | undefined {
    const cached = this.cache.get(toolId);
    if (cached) return cached;
    const base = this.catalog[toolId];
    return base ? { ...base, version: undefined } : undefined;
  }

  private setCacheAndBumpGen(toolId: string, spec: OptionalToolSpec): void {
    this.mutationGen.set(toolId, (this.mutationGen.get(toolId) ?? 0) + 1);
    this.cache.set(toolId, spec);
  }

  private resolveConcurrentCacheOrFallback(
    toolId: string,
    startGen: number,
    fallback: OptionalToolSpec,
  ): OptionalToolSpec {
    if (this.inFlightInstalls.has(toolId) || (this.mutationGen.get(toolId) ?? 0) !== startGen) {
      return this.cache.get(toolId) ?? fallback;
    }
    this.cache.set(toolId, fallback);
    return fallback;
  }

  /** Lazily probes SQLite metadata, `%LOCALAPPDATA%\usagii\tools\<id>`, and trusted workspace `node_modules`. */
  async probe(toolId: string, options: ToolProbeOptions = {}): Promise<OptionalToolSpec> {
    const base = this.requireCatalogSpec(toolId);
    this.probedIds.add(toolId);

    if (this.inFlightInstalls.has(toolId)) {
      const cached = this.cache.get(toolId);
      if (cached && cached.status === 'installing') {
        return cached;
      }
    }

    const startGen = this.mutationGen.get(toolId) ?? 0;
    const isolatedRoot = this.getToolInstallDir(toolId);
    const isolatedPkgDir = join(isolatedRoot, 'node_modules', toolId);
    const nestedIsolate = resolvePackageFromDir(isolatedPkgDir);
    const workspacePkgDir =
      options.trustWorkspace && options.workspaceDir
        ? join(options.workspaceDir, 'node_modules', toolId)
        : null;
    const workspacePkg = workspacePkgDir ? resolvePackageFromDir(workspacePkgDir) : null;

    const resolved = nestedIsolate ?? workspacePkg;
    if (resolved) {
      const chosenInstallDir = nestedIsolate
        ? isolatedRoot
        : (options.workspaceDir ?? isolatedRoot);
      const ready = optionalToolSpecSchema.parse({
        ...base,
        status: 'ready',
        installDir: chosenInstallDir,
        entryPath: resolved.entryPath,
        version: resolved.version,
        errorMessage: undefined,
      });
      const prev = this.cache.get(toolId);
      const current = this.resolveConcurrentCacheOrFallback(toolId, startGen, ready);
      if (
        current === ready &&
        (!prev ||
          prev.status !== ready.status ||
          prev.entryPath !== ready.entryPath ||
          prev.version !== ready.version)
      ) {
        await this.persistRowIfChanged(ready, startGen);
      }
      return current;
    }

    const row = await this.readRow(toolId);
    if (this.inFlightInstalls.has(toolId) || (this.mutationGen.get(toolId) ?? 0) !== startGen) {
      return (
        this.cache.get(toolId) ??
        optionalToolSpecSchema.parse({ ...base, status: 'installing', version: undefined })
      );
    }

    if (
      row &&
      row.status === 'ready' &&
      row.entry_path &&
      existsSync(row.entry_path) &&
      isPathContainedWithin(isolatedPkgDir, row.entry_path)
    ) {
      const ready = optionalToolSpecSchema.parse({
        ...base,
        status: 'ready',
        installDir: row.install_dir,
        entryPath: row.entry_path,
        version: row.version,
        sizeEstimateMb: row.size_estimate_mb,
      });
      return this.resolveConcurrentCacheOrFallback(toolId, startGen, ready);
    }

    if (row && row.status === 'error') {
      const errored = optionalToolSpecSchema.parse({
        ...base,
        status: 'error',
        version: undefined,
        errorMessage: row.error_message ?? 'Previous installation failed',
      });
      return this.resolveConcurrentCacheOrFallback(toolId, startGen, errored);
    }

    const missing = optionalToolSpecSchema.parse({
      ...base,
      status: 'not_installed',
      installDir: undefined,
      entryPath: undefined,
      version: undefined,
      errorMessage: undefined,
    });
    return this.resolveConcurrentCacheOrFallback(toolId, startGen, missing);
  }

  /**
   * Installs an optional tool into `%LOCALAPPDATA%\usagii\tools\<id>\` using `bun add <id>@<version> --ignore-scripts`.
   * Deduplicates concurrent installs and NEVER executes `playwright install`.
   */
  async install(toolId: string): Promise<OptionalToolSpec> {
    const existingPromise = this.inFlightInstalls.get(toolId);
    if (existingPromise) {
      return existingPromise;
    }

    const runPromise = this.performInstall(toolId);
    this.inFlightInstalls.set(toolId, runPromise);
    try {
      return await runPromise;
    } finally {
      this.inFlightInstalls.delete(toolId);
    }
  }

  private async performInstall(toolId: string): Promise<OptionalToolSpec> {
    const base = this.requireCatalogSpec(toolId);
    this.probedIds.add(toolId);
    const installDir = this.getToolInstallDir(toolId);
    mkdirSync(installDir, { recursive: true });
    const manifestPath = join(installDir, 'package.json');
    if (!existsSync(manifestPath)) {
      writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            name: `usagii-tool-${toolId.replace(/[^a-z0-9-]/gi, '-')}`,
            private: true,
          },
          null,
          2,
        ),
        'utf8',
      );
    }

    const bunExe = resolveBunExecutable(this.explicitBunPath);
    if (!bunExe) {
      const msg = 'Bun CLI not found on PATH; cannot install optional tool';
      const failed = optionalToolSpecSchema.parse({
        ...base,
        status: 'error',
        installDir,
        version: undefined,
        errorMessage: msg,
      });
      this.setCacheAndBumpGen(toolId, failed);
      await this.persistRow(failed);
      throw new Error(msg);
    }

    const installing = optionalToolSpecSchema.parse({
      ...base,
      status: 'installing',
      installDir,
      version: undefined,
      errorMessage: undefined,
    });
    this.setCacheAndBumpGen(toolId, installing);
    await this.persistRow(installing);

    // The runtime lock is the install pin; the catalog version is only a fallback.
    const pinnedVersion = this.getPinnedLockEntry(toolId)?.version ?? base.version;
    const packageSpec = pinnedVersion ? `${toolId}@${pinnedVersion}` : toolId;
    const cmd = [bunExe, 'add', '--ignore-scripts', packageSpec];
    let result: ToolCommandOutput;
    try {
      result = await this.runCommand(cmd, installDir, this.installTimeoutMs);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failed = optionalToolSpecSchema.parse({
        ...base,
        status: 'error',
        installDir,
        version: undefined,
        errorMessage: msg.slice(0, 512),
      });
      this.setCacheAndBumpGen(toolId, failed);
      await this.persistRow(failed);
      throw err;
    }

    if (result.exitCode !== 0) {
      const msg = (result.stderr || result.stdout || `bun add failed (${result.exitCode})`).trim();
      const failed = optionalToolSpecSchema.parse({
        ...base,
        status: 'error',
        installDir,
        version: undefined,
        errorMessage: msg.slice(0, 512),
      });
      this.setCacheAndBumpGen(toolId, failed);
      await this.persistRow(failed);
      throw new Error(msg);
    }

    const pkgDir = join(installDir, 'node_modules', toolId);
    const resolved = resolvePackageFromDir(pkgDir);
    if (!resolved) {
      const msg = `Installed package ${toolId} missing valid contained entry module under ${pkgDir}`;
      const failed = optionalToolSpecSchema.parse({
        ...base,
        status: 'error',
        installDir,
        version: undefined,
        errorMessage: msg.slice(0, 512),
      });
      this.setCacheAndBumpGen(toolId, failed);
      await this.persistRow(failed);
      throw new Error(msg);
    }

    const ready = optionalToolSpecSchema.parse({
      ...base,
      status: 'ready',
      installDir,
      entryPath: resolved.entryPath,
      version: resolved.version,
      errorMessage: undefined,
    });
    this.setCacheAndBumpGen(toolId, ready);
    await this.persistRow(ready);
    return ready;
  }

  async resolveEntryPath(toolId: string, options: ToolProbeOptions = {}): Promise<string | null> {
    const spec = await this.probe(toolId, options);
    return spec.status === 'ready' && spec.entryPath ? spec.entryPath : null;
  }

  private requireCatalogSpec(toolId: string): OptionalToolSpec {
    const spec = this.catalog[toolId];
    if (!spec) {
      throw new Error(`Unknown optional tool id: ${toolId}`);
    }
    return spec;
  }

  private async readRow(toolId: string): Promise<InstalledToolRow | null> {
    if (this.store) {
      try {
        return await this.store.getTool(toolId);
      } catch (err) {
        console.warn('[ToolManager] failed to read installed_tools metadata:', err);
        return null;
      }
    }
    if (!this.dbStore) return null;
    try {
      return this.dbStore.getTool({ toolId });
    } catch (err) {
      console.warn('[ToolManager] failed to read installed_tools metadata:', err);
      return null;
    }
  }

  private async persistRowIfChanged(spec: OptionalToolSpec, startGen: number): Promise<void> {
    const row = await this.readRow(spec.id);
    if (this.inFlightInstalls.has(spec.id) || (this.mutationGen.get(spec.id) ?? 0) !== startGen) {
      return;
    }
    if (
      row &&
      row.status === spec.status &&
      row.entry_path === (spec.entryPath ?? '') &&
      row.version === (spec.version ?? '0.0.0')
    ) {
      return;
    }
    await this.persistRow(spec);
  }

  private async persistRow(spec: OptionalToolSpec): Promise<void> {
    const installDir = spec.installDir ?? this.getToolInstallDir(spec.id);
    if (this.store) {
      try {
        await this.store.upsertTool(spec, installDir);
      } catch (err) {
        console.warn('[ToolManager] failed to persist installed_tools metadata:', err);
      }
      return;
    }
    if (!this.dbStore) return;
    try {
      this.dbStore.upsertTool({ spec, installDir });
    } catch (err) {
      console.warn('[ToolManager] failed to persist installed_tools metadata:', err);
    }
  }
}
