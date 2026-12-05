import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { TerminalProfileId } from '@usagii/shared';

/** Machine probes used to resolve profiles; injectable for tests. */
export interface ShellProbe {
  readonly platform: NodeJS.Platform;
  /** Absolute path of an executable on PATH, or null. */
  which(name: string): string | null;
  exists(path: string): boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export const defaultShellProbe = (
  env: Readonly<Record<string, string | undefined>>,
): ShellProbe => ({
  platform: process.platform,
  which: (name) => Bun.which(name),
  exists: (path) => existsSync(path),
  env,
});

/** A shell ready to spawn. */
export interface ResolvedShell {
  readonly profile: TerminalProfileId;
  readonly command: readonly string[];
}

/** Menu order per platform family. Nothing here is assumed to exist: every entry is probed. */
const WINDOWS_ORDER: readonly TerminalProfileId[] = ['pwsh', 'powershell', 'cmd', 'gitbash', 'wsl'];
const POSIX_ORDER: readonly TerminalProfileId[] = ['zsh', 'bash', 'fish', 'sh', 'pwsh'];

const isWindows = (probe: ShellProbe): boolean => probe.platform === 'win32';

const programFiles = (probe: ShellProbe): readonly string[] =>
  [probe.env.ProgramFiles, probe.env.ProgramW6432, probe.env['ProgramFiles(x86)']].filter(
    (dir): dir is string => typeof dir === 'string' && dir.length > 0,
  );

function findPwsh(probe: ShellProbe): string | null {
  const onPath = probe.which('pwsh');
  if (onPath) return onPath;
  if (!isWindows(probe)) return null;
  for (const dir of programFiles(probe)) {
    const candidate = join(dir, 'PowerShell', '7', 'pwsh.exe');
    if (probe.exists(candidate)) return candidate;
  }
  return null;
}

function findGitBash(probe: ShellProbe): string | null {
  for (const dir of programFiles(probe)) {
    const candidate = join(dir, 'Git', 'bin', 'bash.exe');
    if (probe.exists(candidate)) return candidate;
  }
  // `bash` on PATH may be the WSL launcher (System32/WindowsApps); only accept a Git install.
  const onPath = probe.which('bash');
  if (onPath && /[\\/]git[\\/]/i.test(onPath)) return onPath;
  return null;
}

/** POSIX interactive shells take `-l` so the user's profile (PATH, prompt) loads like a normal terminal. */
const posixShell = (profile: TerminalProfileId, path: string | null): ResolvedShell | null =>
  path ? { profile, command: [path, '-l'] } : null;

/**
 * Resolves a profile to a spawnable command on this platform, or null when it cannot start here.
 * On Windows `pwsh` falls back to Windows PowerShell when PowerShell 7 is missing.
 */
export function resolveShell(profile: TerminalProfileId, probe: ShellProbe): ResolvedShell | null {
  const win = isWindows(probe);
  switch (profile) {
    case 'pwsh': {
      const pwsh = findPwsh(probe);
      if (pwsh) return { profile: 'pwsh', command: [pwsh, '-NoLogo'] };
      return win ? resolveShell('powershell', probe) : null;
    }
    case 'powershell': {
      const exe = win ? probe.which('powershell') : null;
      return exe ? { profile: 'powershell', command: [exe, '-NoLogo'] } : null;
    }
    case 'cmd': {
      const exe = win ? (probe.which('cmd') ?? probe.env.ComSpec ?? null) : null;
      return exe ? { profile: 'cmd', command: [exe, '/Q'] } : null;
    }
    case 'gitbash': {
      const bash = win ? findGitBash(probe) : null;
      return bash ? { profile: 'gitbash', command: [bash, '--login', '-i'] } : null;
    }
    case 'wsl': {
      const wsl = win ? probe.which('wsl') : null;
      return wsl ? { profile: 'wsl', command: [wsl] } : null;
    }
    case 'zsh':
    case 'bash':
    case 'fish':
    case 'sh':
      return win ? null : posixShell(profile, probe.which(profile));
  }
}

/** The user's login shell on POSIX (`$SHELL`), when it is one of the known profiles. */
function loginShellProfile(probe: ShellProbe): TerminalProfileId | null {
  const shell = probe.env.SHELL;
  if (!shell) return null;
  const name = basename(shell);
  return (POSIX_ORDER as readonly string[]).includes(name) ? (name as TerminalProfileId) : null;
}

/**
 * The shell a new terminal starts when no profile is requested: PowerShell 7, else Windows PowerShell, else
 * cmd on Windows; the login shell (`$SHELL`), else the first available POSIX shell elsewhere.
 */
export function resolveDefaultShell(probe: ShellProbe): ResolvedShell | null {
  const candidates: readonly TerminalProfileId[] = isWindows(probe)
    ? ['pwsh', 'cmd']
    : [
        ...(loginShellProfile(probe) ? [loginShellProfile(probe) as TerminalProfileId] : []),
        ...POSIX_ORDER,
      ];
  for (const id of candidates) {
    const resolved = resolveShell(id, probe);
    if (resolved) return resolved;
  }
  return null;
}

/** Profiles that can start on this machine, in menu order, plus the platform default. */
export function listAvailableProfiles(probe: ShellProbe): {
  readonly available: TerminalProfileId[];
  readonly defaultProfile: TerminalProfileId | null;
} {
  const order = isWindows(probe) ? WINDOWS_ORDER : POSIX_ORDER;
  const available = order.filter((id) => {
    const resolved = resolveShell(id, probe);
    // A profile that only resolves through a fallback (pwsh -> powershell) is not its own entry.
    return resolved !== null && resolved.profile === id;
  });
  return { available, defaultProfile: resolveDefaultShell(probe)?.profile ?? null };
}
