import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, win32 } from 'node:path';
import type { ExternalAppCategory, ExternalAppEntry, ExternalAppId } from '@usagii/shared';
import {
  resolveContainedPath,
  WorktreeBrokerError,
  type WorktreeFsPort,
} from '../acp/worktree-broker';
import { classifyPath, toWslUnc } from '../wsl/paths';

const join = win32.join;

/**
 * Host probe for the external-app detector (`platform`, `which`, `exists`, `env`).
 * @primitive ExternalAppProbe
 * @invariants Every detection goes through this port; nothing is assumed installed.
 * @consumers `ExternalAppCatalog`, `listAvailableExternalApps`, `resolveExternalAppCommand`.
 */
export interface ExternalAppProbe {
  readonly platform: NodeJS.Platform;
  which(name: string): string | null;
  exists(path: string): boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface ExternalAppLaunchSpec {
  readonly appId: ExternalAppId;
  readonly argv: readonly string[];
  /**
   * Windows only: the argv is already quoted for the target's own command-line parser
   * (Explorer's `/select,"<path>"`), so it is passed through unchanged.
   */
  readonly windowsVerbatimArguments?: boolean;
}

export interface ExternalAppLaunchOptions {
  readonly windowsVerbatimArguments?: boolean;
}

/**
 * Starts a process from a direct argv (never a shell). Returns true when the OS created the
 * process; a missing or non-executable binary returns false. It does not report whether the
 * app later shows a window.
 */
export type ExternalAppLauncher = (
  argv: readonly string[],
  options?: ExternalAppLaunchOptions,
) => boolean;

type LaunchTarget = { readonly fullPath: string; readonly isDir: boolean };

interface AppDescriptor {
  readonly id: ExternalAppId;
  readonly label: (platform: NodeJS.Platform) => string;
  readonly category: ExternalAppCategory;
  readonly resolveExe: (probe: ExternalAppProbe) => string | null;
  readonly buildArgs: (
    exe: string,
    target: LaunchTarget,
    platform: NodeJS.Platform,
  ) => readonly string[] | Omit<ExternalAppLaunchSpec, 'appId'>;
}

export const defaultExternalAppProbe = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): ExternalAppProbe => ({
  platform: process.platform,
  which: (name) => Bun.which(name),
  exists: (path) => existsSync(path),
  env,
});

export const defaultExternalAppLauncher: ExternalAppLauncher = (argv, options) => {
  if (argv.length === 0) return false;
  try {
    // Bun.spawn throws synchronously when the binary is missing or not executable.
    const proc = Bun.spawn([...argv], {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
      windowsVerbatimArguments: options?.windowsVerbatimArguments === true,
    });
    proc.unref();
    return typeof proc.pid === 'number' && proc.pid > 0;
  } catch {
    return false;
  }
};

/**
 * Windows batch/PowerShell launchers (`code.cmd`) would run through `cmd.exe`/`powershell`,
 * which is a shell and rejects file names containing `%`, `&`, `^`, ... — never spawn them.
 */
function isWindowsShellShim(path: string): boolean {
  return /\.(?:cmd|bat|ps1)$/i.test(path);
}

/** Finds `exeName` in the first few ancestors of a CLI shim (`<install>\bin\code.cmd`). */
function exeNearShim(probe: ExternalAppProbe, shimPath: string, exeName: string): string | null {
  let dir = win32.dirname(shimPath);
  for (let depth = 0; depth < 4; depth += 1) {
    const candidate = join(dir, exeName);
    if (probe.exists(candidate)) return candidate;
    const parent = win32.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function winDirs(probe: ExternalAppProbe): {
  readonly localAppData: string[];
  readonly programFiles: string[];
  readonly windowsDir: string;
} {
  const localAppData = [probe.env.LOCALAPPDATA].filter(
    (d): d is string => typeof d === 'string' && d.length > 0,
  );
  const programFiles = [
    probe.env.ProgramFiles,
    probe.env.ProgramW6432,
    probe.env['ProgramFiles(x86)'],
  ].filter((d): d is string => typeof d === 'string' && d.length > 0);
  const windowsDir = probe.env.SystemRoot || probe.env.WINDIR || 'C:\\Windows';
  return { localAppData, programFiles, windowsDir };
}

function firstExisting(probe: ExternalAppProbe, candidates: readonly string[]): string | null {
  for (const candidate of candidates) {
    if (candidate && probe.exists(candidate)) return candidate;
  }
  return null;
}

function probeCliOrPaths(
  probe: ExternalAppProbe,
  cliNames: readonly string[],
  winPaths: readonly string[],
  macAppPaths: readonly string[] = [],
  winShimExe?: string,
): string | null {
  if (probe.platform === 'win32') {
    // Known install locations first: they point at the real .exe, never a shim.
    const known = firstExisting(probe, winPaths);
    if (known) return known;
    for (const cli of cliNames) {
      const found = probe.which(cli);
      if (!found) continue;
      if (!isWindowsShellShim(found)) return found;
      const exe = winShimExe ? exeNearShim(probe, found, winShimExe) : null;
      if (exe) return exe;
    }
    return null;
  }
  for (const cli of cliNames) {
    const found = probe.which(cli);
    if (found) return found;
  }
  if (probe.platform === 'darwin') {
    return firstExisting(probe, macAppPaths);
  }
  return null;
}

function buildDirectArgs(
  exe: string,
  target: { readonly fullPath: string; readonly isDir: boolean },
  platform: NodeJS.Platform,
): readonly string[] {
  if (platform === 'darwin' && exe.endsWith('.app')) {
    return ['open', '-a', exe, target.fullPath];
  }
  return [exe, target.fullPath];
}

function jetBrainsDescriptor(
  id: ExternalAppId,
  label: string,
  cli: string,
  winFolderNames: readonly string[],
  winExe: string,
  macApp: string,
): AppDescriptor {
  return {
    id,
    label: () => label,
    category: 'ide',
    resolveExe: (probe) => {
      const { localAppData, programFiles } = winDirs(probe);
      const winCandidates: string[] = [];
      for (const base of [...localAppData.map((d) => join(d, 'Programs')), ...programFiles]) {
        for (const folder of winFolderNames) {
          winCandidates.push(join(base, folder, 'bin', winExe));
        }
      }
      return probeCliOrPaths(probe, [cli], winCandidates, [`/Applications/${macApp}.app`]);
    },
    buildArgs: buildDirectArgs,
  };
}

const APP_DESCRIPTORS: readonly AppDescriptor[] = [
  {
    id: 'vscode',
    label: () => 'Visual Studio Code',
    category: 'ide',
    resolveExe: (probe) => {
      const { localAppData, programFiles } = winDirs(probe);
      return probeCliOrPaths(
        probe,
        ['code'],
        [
          ...localAppData.map((d) => join(d, 'Programs', 'Microsoft VS Code', 'Code.exe')),
          ...programFiles.map((d) => join(d, 'Microsoft VS Code', 'Code.exe')),
        ],
        ['/Applications/Visual Studio Code.app'],
        'Code.exe',
      );
    },
    buildArgs: buildDirectArgs,
  },
  {
    id: 'vscode-insiders',
    label: () => 'VS Code Insiders',
    category: 'ide',
    resolveExe: (probe) => {
      const { localAppData, programFiles } = winDirs(probe);
      return probeCliOrPaths(
        probe,
        ['code-insiders'],
        [
          ...localAppData.map((d) =>
            join(d, 'Programs', 'Microsoft VS Code Insiders', 'Code - Insiders.exe'),
          ),
          ...programFiles.map((d) => join(d, 'Microsoft VS Code Insiders', 'Code - Insiders.exe')),
        ],
        ['/Applications/Visual Studio Code - Insiders.app'],
        'Code - Insiders.exe',
      );
    },
    buildArgs: buildDirectArgs,
  },
  {
    id: 'cursor',
    label: () => 'Cursor',
    category: 'ide',
    resolveExe: (probe) => {
      const { localAppData, programFiles } = winDirs(probe);
      return probeCliOrPaths(
        probe,
        ['cursor'],
        [
          ...localAppData.map((d) => join(d, 'Programs', 'cursor', 'Cursor.exe')),
          ...programFiles.map((d) => join(d, 'cursor', 'Cursor.exe')),
        ],
        ['/Applications/Cursor.app'],
        'Cursor.exe',
      );
    },
    buildArgs: buildDirectArgs,
  },
  {
    id: 'antigravity',
    label: () => 'Antigravity',
    category: 'ide',
    resolveExe: (probe) => {
      const { localAppData, programFiles } = winDirs(probe);
      return probeCliOrPaths(
        probe,
        ['antigravity'],
        [
          ...localAppData.map((d) => join(d, 'Programs', 'Antigravity', 'Antigravity.exe')),
          ...programFiles.map((d) => join(d, 'Antigravity', 'Antigravity.exe')),
        ],
        ['/Applications/Antigravity.app'],
        'Antigravity.exe',
      );
    },
    buildArgs: buildDirectArgs,
  },
  {
    id: 'windsurf',
    label: () => 'Windsurf',
    category: 'ide',
    resolveExe: (probe) => {
      const { localAppData, programFiles } = winDirs(probe);
      return probeCliOrPaths(
        probe,
        ['windsurf'],
        [
          ...localAppData.map((d) => join(d, 'Programs', 'Windsurf', 'Windsurf.exe')),
          ...programFiles.map((d) => join(d, 'Windsurf', 'Windsurf.exe')),
        ],
        ['/Applications/Windsurf.app'],
        'Windsurf.exe',
      );
    },
    buildArgs: buildDirectArgs,
  },
  {
    id: 'zed',
    label: () => 'Zed',
    category: 'ide',
    resolveExe: (probe) => {
      const { localAppData } = winDirs(probe);
      return probeCliOrPaths(
        probe,
        ['zed'],
        localAppData.map((d) => join(d, 'Programs', 'Zed', 'Zed.exe')),
        ['/Applications/Zed.app'],
        'Zed.exe',
      );
    },
    buildArgs: buildDirectArgs,
  },
  {
    id: 'visualstudio',
    label: () => 'Microsoft Visual Studio',
    category: 'ide',
    resolveExe: (probe) => {
      if (probe.platform !== 'win32') return null;
      const { programFiles } = winDirs(probe);
      const candidates: string[] = [];
      for (const dir of programFiles) {
        for (const year of ['2026', '2022', '2019']) {
          for (const edition of ['Enterprise', 'Professional', 'Community', 'Preview']) {
            candidates.push(
              join(dir, 'Microsoft Visual Studio', year, edition, 'Common7', 'IDE', 'devenv.exe'),
            );
          }
        }
      }
      return firstExisting(probe, candidates);
    },
    buildArgs: buildDirectArgs,
  },
  jetBrainsDescriptor('rider', 'JetBrains Rider', 'rider', ['Rider'], 'rider64.exe', 'Rider'),
  jetBrainsDescriptor(
    'webstorm',
    'JetBrains WebStorm',
    'webstorm',
    ['WebStorm'],
    'webstorm64.exe',
    'WebStorm',
  ),
  jetBrainsDescriptor(
    'idea',
    'IntelliJ IDEA',
    'idea',
    ['IntelliJ IDEA', 'IntelliJ IDEA Ultimate', 'IntelliJ IDEA Community Edition'],
    'idea64.exe',
    'IntelliJ IDEA',
  ),
  jetBrainsDescriptor(
    'pycharm',
    'PyCharm',
    'pycharm',
    ['PyCharm', 'PyCharm Professional', 'PyCharm Community Edition'],
    'pycharm64.exe',
    'PyCharm',
  ),
  jetBrainsDescriptor('goland', 'GoLand', 'goland', ['GoLand'], 'goland64.exe', 'GoLand'),
  {
    id: 'sublime',
    label: () => 'Sublime Text',
    category: 'ide',
    resolveExe: (probe) => {
      const { programFiles } = winDirs(probe);
      return probeCliOrPaths(
        probe,
        ['subl'],
        [
          ...programFiles.map((d) => join(d, 'Sublime Text', 'sublime_text.exe')),
          ...programFiles.map((d) => join(d, 'Sublime Text 3', 'sublime_text.exe')),
        ],
        ['/Applications/Sublime Text.app'],
      );
    },
    buildArgs: buildDirectArgs,
  },
  {
    id: 'notepadpp',
    label: () => 'Notepad++',
    category: 'ide',
    resolveExe: (probe) => {
      if (probe.platform !== 'win32') return null;
      const { programFiles } = winDirs(probe);
      return probeCliOrPaths(
        probe,
        ['notepad++'],
        programFiles.map((d) => join(d, 'Notepad++', 'notepad++.exe')),
      );
    },
    buildArgs: buildDirectArgs,
  },
  {
    id: 'notepad',
    label: () => 'Notepad',
    category: 'ide',
    resolveExe: (probe) => {
      if (probe.platform !== 'win32') return null;
      const { windowsDir } = winDirs(probe);
      return probeCliOrPaths(probe, ['notepad'], [join(windowsDir, 'System32', 'notepad.exe')]);
    },
    buildArgs: buildDirectArgs,
  },
  {
    id: 'file-explorer',
    label: (platform) =>
      platform === 'darwin' ? 'Finder' : platform === 'win32' ? 'File Explorer' : 'Files',
    category: 'explorer',
    resolveExe: (probe) => {
      if (probe.platform === 'win32') {
        const { windowsDir } = winDirs(probe);
        return probe.which('explorer') ?? firstExisting(probe, [join(windowsDir, 'explorer.exe')]);
      }
      if (probe.platform === 'darwin') {
        return probe.which('open') ?? (probe.exists('/usr/bin/open') ? '/usr/bin/open' : null);
      }
      return (
        probe.which('nautilus') ??
        probe.which('dolphin') ??
        probe.which('thunar') ??
        probe.which('nemo') ??
        probe.which('xdg-open')
      );
    },
    buildArgs: (exe, target, platform) => {
      if (platform === 'win32') {
        if (target.isDir) return [exe, target.fullPath];
        // Explorer splits an unquoted `/select,` value on commas, and default argv quoting
        // wraps the whole switch, so pass `/select,"<path>"` verbatim. A `"` cannot be quoted
        // there (possible on WSL file systems): open the containing folder instead.
        if (target.fullPath.includes('"')) return [exe, win32.dirname(target.fullPath)];
        return {
          argv: [exe, `/select,"${target.fullPath}"`],
          windowsVerbatimArguments: true,
        };
      }
      if (platform === 'darwin') {
        return target.isDir ? [exe, target.fullPath] : [exe, '-R', target.fullPath];
      }
      const dir = target.isDir ? target.fullPath : dirname(target.fullPath);
      return [exe, dir];
    },
  },
  {
    id: 'files-app',
    label: () => 'Files',
    category: 'explorer',
    resolveExe: (probe) => {
      if (probe.platform !== 'win32') return null;
      const { localAppData } = winDirs(probe);
      return probeCliOrPaths(
        probe,
        ['files-stable', 'files'],
        [
          ...localAppData.map((d) => join(d, 'Microsoft', 'WindowsApps', 'files-stable.exe')),
          ...localAppData.map((d) => join(d, 'Microsoft', 'WindowsApps', 'files.exe')),
        ],
      );
    },
    buildArgs: (exe, target) => [exe, target.isDir ? target.fullPath : dirname(target.fullPath)],
  },
  {
    id: 'dopus',
    label: () => 'Directory Opus',
    category: 'explorer',
    resolveExe: (probe) => {
      if (probe.platform !== 'win32') return null;
      const { programFiles } = winDirs(probe);
      return firstExisting(
        probe,
        programFiles.map((d) => join(d, 'GPSoftware', 'Directory Opus', 'dopusrt.exe')),
      );
    },
    buildArgs: (exe, target) => [
      exe,
      '/cmd',
      'Go',
      target.isDir ? target.fullPath : dirname(target.fullPath),
    ],
  },
  {
    id: 'onecommander',
    label: () => 'OneCommander',
    category: 'explorer',
    resolveExe: (probe) => {
      if (probe.platform !== 'win32') return null;
      const { localAppData, programFiles } = winDirs(probe);
      return firstExisting(probe, [
        ...localAppData.map((d) => join(d, 'Programs', 'OneCommander', 'OneCommander.exe')),
        ...programFiles.map((d) => join(d, 'OneCommander', 'OneCommander.exe')),
        'C:\\OneCommander\\OneCommander.exe',
      ]);
    },
    buildArgs: (exe, target) => [exe, target.isDir ? target.fullPath : dirname(target.fullPath)],
  },
  {
    id: 'totalcmd',
    label: () => 'Total Commander',
    category: 'explorer',
    resolveExe: (probe) => {
      if (probe.platform !== 'win32') return null;
      const { programFiles } = winDirs(probe);
      return firstExisting(probe, [
        ...programFiles.map((d) => join(d, 'totalcmd', 'TOTALCMD64.EXE')),
        'C:\\totalcmd\\TOTALCMD64.EXE',
      ]);
    },
    buildArgs: (exe, target) => [
      exe,
      '/O',
      `/L=${target.isDir ? target.fullPath : dirname(target.fullPath)}`,
    ],
  },
  {
    id: 'windows-terminal',
    label: () => 'Windows Terminal',
    category: 'terminal',
    resolveExe: (probe) => {
      if (probe.platform !== 'win32') return null;
      const { localAppData } = winDirs(probe);
      return probeCliOrPaths(
        probe,
        ['wt'],
        localAppData.map((d) => join(d, 'Microsoft', 'WindowsApps', 'wt.exe')),
      );
    },
    buildArgs: (exe, target) => [
      exe,
      '-d',
      target.isDir ? target.fullPath : dirname(target.fullPath),
    ],
  },
  {
    id: 'pwsh',
    label: () => 'PowerShell',
    category: 'terminal',
    resolveExe: (probe) => {
      if (probe.platform !== 'win32') return null;
      const { programFiles } = winDirs(probe);
      return probeCliOrPaths(
        probe,
        ['pwsh'],
        programFiles.map((d) => join(d, 'PowerShell', '7', 'pwsh.exe')),
      );
    },
    buildArgs: (exe, target) => [
      exe,
      '-NoExit',
      '-WorkingDirectory',
      target.isDir ? target.fullPath : dirname(target.fullPath),
    ],
  },
  {
    id: 'iterm',
    label: () => 'iTerm2',
    category: 'terminal',
    resolveExe: (probe) =>
      probe.platform === 'darwin' ? firstExisting(probe, ['/Applications/iTerm.app']) : null,
    buildArgs: (exe, target) => [
      'open',
      '-a',
      exe,
      target.isDir ? target.fullPath : dirname(target.fullPath),
    ],
  },
  {
    id: 'terminal-app',
    label: () => 'Terminal',
    category: 'terminal',
    resolveExe: (probe) =>
      probe.platform === 'darwin'
        ? firstExisting(probe, ['/System/Applications/Utilities/Terminal.app'])
        : null,
    buildArgs: (exe, target) => [
      'open',
      '-a',
      exe,
      target.isDir ? target.fullPath : dirname(target.fullPath),
    ],
  },
];

interface DetectedApps {
  readonly apps: ExternalAppEntry[];
  readonly defaultAppId: ExternalAppId | null;
  readonly exes: ReadonlyMap<ExternalAppId, string>;
}

function detectApps(probe: ExternalAppProbe): DetectedApps {
  const apps: ExternalAppEntry[] = [];
  const exes = new Map<ExternalAppId, string>();
  for (const desc of APP_DESCRIPTORS) {
    const exe = desc.resolveExe(probe);
    if (exe) {
      exes.set(desc.id, exe);
      apps.push({
        id: desc.id,
        label: desc.label(probe.platform),
        category: desc.category,
      });
    }
  }
  const preferredIde = apps.find((a) => a.category === 'ide' && a.id !== 'notepad');
  const fallback = apps[0] ?? null;
  return { apps, defaultAppId: preferredIde?.id ?? fallback?.id ?? null, exes };
}

function buildLaunchSpec(
  descriptor: AppDescriptor,
  exe: string,
  target: LaunchTarget,
  platform: NodeJS.Platform,
): ExternalAppLaunchSpec {
  const built = descriptor.buildArgs(exe, target, platform);
  if (Array.isArray(built)) {
    return { appId: descriptor.id, argv: built as readonly string[] };
  }
  const spec = built as Omit<ExternalAppLaunchSpec, 'appId'>;
  return { appId: descriptor.id, ...spec };
}

/** Lists every IDE, editor, file explorer, and terminal actually detected on this host machine. */
export function listAvailableExternalApps(probe: ExternalAppProbe = defaultExternalAppProbe()): {
  readonly apps: ExternalAppEntry[];
  readonly defaultAppId: ExternalAppId | null;
} {
  const { apps, defaultAppId } = detectApps(probe);
  return { apps, defaultAppId };
}

/**
 * Builds a spawnable argv for the requested (or default) detected desktop app. An explicit
 * `requestedAppId` probes only that app; the default needs the full scan.
 */
export function resolveExternalAppCommand(
  requestedAppId: ExternalAppId | undefined,
  target: LaunchTarget,
  probe: ExternalAppProbe = defaultExternalAppProbe(),
): ExternalAppLaunchSpec | null {
  const chosenId = requestedAppId ?? detectApps(probe).defaultAppId;
  if (!chosenId) return null;
  const descriptor = APP_DESCRIPTORS.find((d) => d.id === chosenId);
  if (!descriptor) return null;
  const exe = descriptor.resolveExe(probe);
  if (!exe) return null;
  return buildLaunchSpec(descriptor, exe, target, probe.platform);
}

const DEFAULT_CATALOG_TTL_MS = 60_000;

/**
 * Cached view of the desktop apps installed on this host.
 * @primitive ExternalAppCatalog
 * @invariants
 * - One full probe scan (~100 synchronous `exists`/`which` calls) per `ttlMs`, shared by
 *   `workspace.apps.list` and `workspace.openExternal`; `invalidate()` forces a rescan.
 * - Never spawns anything itself; returns direct-argv `ExternalAppLaunchSpec`s only.
 * @consumers `WorkspaceService` (`workspace.apps.list`, `workspace.openExternal`), `launchExternalApp`.
 */
export class ExternalAppCatalog {
  readonly probe: ExternalAppProbe;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private snapshot: { readonly at: number; readonly detected: DetectedApps } | null = null;

  constructor(
    probe: ExternalAppProbe = defaultExternalAppProbe(),
    options: { readonly ttlMs?: number; readonly now?: () => number } = {},
  ) {
    this.probe = probe;
    this.ttlMs = options.ttlMs ?? DEFAULT_CATALOG_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  private detected(): DetectedApps {
    const at = this.now();
    if (!this.snapshot || at - this.snapshot.at >= this.ttlMs) {
      this.snapshot = { at, detected: detectApps(this.probe) };
    }
    return this.snapshot.detected;
  }

  list(): { readonly apps: ExternalAppEntry[]; readonly defaultAppId: ExternalAppId | null } {
    const { apps, defaultAppId } = this.detected();
    return { apps: [...apps], defaultAppId };
  }

  resolveCommand(
    requestedAppId: ExternalAppId | undefined,
    target: LaunchTarget,
  ): ExternalAppLaunchSpec | null {
    const detected = this.detected();
    const chosenId = requestedAppId ?? detected.defaultAppId;
    if (!chosenId) return null;
    const exe = detected.exes.get(chosenId);
    const descriptor = APP_DESCRIPTORS.find((d) => d.id === chosenId);
    if (!exe || !descriptor) return null;
    return buildLaunchSpec(descriptor, exe, target, this.probe.platform);
  }

  invalidate(): void {
    this.snapshot = null;
  }
}

/** File-system port used to resolve and classify an external-open target. */
export interface ExternalTargetFs {
  readonly realpathSync: (path: string) => string;
  readonly existsSync: (path: string) => boolean;
  /** Throws when the path does not exist. */
  readonly isDirectory: (path: string) => boolean;
}

const DEFAULT_TARGET_FS: ExternalTargetFs = {
  realpathSync: (p) => realpathSync(p),
  existsSync,
  isDirectory: (p) => statSync(p).isDirectory(),
};

function readOnlyFsPort(fs: ExternalTargetFs): WorktreeFsPort {
  const denied = (): never => {
    throw new WorktreeBrokerError('path_denied');
  };
  return {
    realpathSync: fs.realpathSync,
    existsSync: fs.existsSync,
    statSync: denied,
    readFileSync: denied,
    writeFileSync: denied,
    mkdirSync: denied,
  };
}

function isDirectoryOrDeny(fs: ExternalTargetFs, path: string): boolean {
  try {
    return fs.isDirectory(path);
  } catch {
    throw new WorktreeBrokerError('path_denied');
  }
}

/**
 * Validates and resolves the host-side target path strictly inside `worktreeRoot`.
 * A Linux `worktreeRoot` with `distro` is projected to `\\wsl.localhost\<distro>\...`, which
 * exists only on Windows hosts; elsewhere it is denied. Every failure (bad root, bad distro,
 * escape, missing file) is `WorktreeBrokerError('path_denied')`.
 */
export function resolveExternalTarget(
  worktreeRoot: string,
  relPath?: string,
  distro?: string,
  options: { readonly platform?: NodeJS.Platform; readonly fs?: ExternalTargetFs } = {},
): LaunchTarget {
  const platform = options.platform ?? process.platform;
  const fs = options.fs ?? DEFAULT_TARGET_FS;
  const port = readOnlyFsPort(fs);
  const root = worktreeRoot.trim();
  const cleanRel = relPath?.trim() ?? '';
  if (root.includes('\0') || cleanRel.includes('\0')) {
    throw new WorktreeBrokerError('path_denied');
  }
  let classified: ReturnType<typeof classifyPath>;
  try {
    classified = classifyPath(root);
  } catch {
    throw new WorktreeBrokerError('path_denied');
  }
  let resolved: string;
  if (classified.kind === 'posix' && distro) {
    if (platform !== 'win32') {
      throw new WorktreeBrokerError('path_denied');
    }
    if (cleanRel.startsWith('/') || cleanRel.startsWith('\\')) {
      throw new WorktreeBrokerError('path_denied');
    }
    let uncRoot: string;
    try {
      uncRoot = toWslUnc(distro, classified.path);
    } catch {
      throw new WorktreeBrokerError('path_denied');
    }
    const winRel = cleanRel ? cleanRel.replaceAll('/', '\\') : '.';
    resolved = resolveContainedPath(uncRoot, winRel, { fs: port });
  } else {
    resolved = resolveContainedPath(root, cleanRel || '.', { fs: port });
  }
  return { fullPath: resolved, isDir: isDirectoryOrDeny(fs, resolved) };
}

/**
 * Opens a contained workspace file or folder in a detected desktop app without shell execution.
 * `opened` is true when the OS created the app's process (see `ExternalAppLauncher`); a failed
 * launch also drops the catalog cache so an uninstalled app disappears on the next list.
 */
export function launchExternalApp(
  input: {
    readonly worktreeRoot: string;
    readonly relPath?: string;
    readonly appId?: ExternalAppId;
    readonly distro?: string;
  },
  catalog: ExternalAppCatalog = new ExternalAppCatalog(),
  launcher: ExternalAppLauncher = defaultExternalAppLauncher,
  targetOptions: { readonly fs?: ExternalTargetFs } = {},
): { readonly opened: boolean; readonly appId: ExternalAppId | null } {
  const target = resolveExternalTarget(input.worktreeRoot, input.relPath, input.distro, {
    platform: catalog.probe.platform,
    fs: targetOptions.fs,
  });
  const spec = catalog.resolveCommand(input.appId, target);
  if (!spec) {
    return { opened: false, appId: null };
  }
  const opened = launcher(
    spec.argv,
    spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : undefined,
  );
  if (!opened) catalog.invalidate();
  return { opened, appId: spec.appId };
}
