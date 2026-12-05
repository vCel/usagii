import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildSafeChildEnv, isSecretEnvName } from '../acp/transport/process-tree';

/**
 * @primitive EnvSanitizer
 * @invariants
 * - On `OfficialBinaryRoute`, case-insensitively scrubs `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
 *   `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, and any secret-named variables from inherited child
 *   environments and allowlists so official CLIs never silently bill an API key when consumer
 *   subscription auth is intended.
 * - When `inheritSystemDefaultCliLogins === false`, routes `HOME`, `USERPROFILE`,
 *   `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `APPDATA`, and `LOCALAPPDATA` into a
 *   manual per-profile `cli-home` directory without ever reading, copying, or scraping system OAuth
 *   tokens or credential files.
 * - Resolves Windows `.cmd`/`.bat`/`.exe` shims deterministically across `PATH`, `~/.local/bin`,
 *   `%APPDATA%\npm`, and `~/.opencode/bin`.
 * @consumers `AcpAdapter` (`sanitizeChildEnv`), `acp/probe.ts` (`resolveWindowsCliShim`)
 */

export type AuthRouteKind = 'OfficialBinaryRoute' | 'DirectApiKeyRoute' | 'LocalRoute';

export const SCRUBBED_PROVIDER_API_KEY_VARS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
] as const;

const SCRUBBED_KEY_SET = new Set<string>(
  SCRUBBED_PROVIDER_API_KEY_VARS.map((k) => k.toUpperCase()),
);

export interface ProfileCliHomeOptions {
  readonly inheritSystemDefaultCliLogins: boolean;
  readonly profileCliHomeDir?: string;
  readonly ensureDirs?: boolean;
}

export interface SanitizeChildEnvInput {
  readonly route: AuthRouteKind;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly allowlist?: readonly string[];
  readonly endpointEnv?: Readonly<Record<string, string>>;
  readonly allowEndpointOverlay?: boolean;
  readonly profileIsolation?: ProfileCliHomeOptions;
}

function isScrubbedOfficialKey(name: string): boolean {
  const upper = name.toUpperCase();
  if (SCRUBBED_KEY_SET.has(upper)) return true;
  // One secret denylist shared with `buildSafeChildEnv`'s override guard.
  return isSecretEnvName(name);
}

/**
 * Builds a sanitized child environment enforcing disjoint auth routes and optional manual
 * per-profile `cli-home` isolation.
 */
export function sanitizeChildEnv(input: SanitizeChildEnvInput): Record<string, string> {
  const baseEnv = input.baseEnv ?? {};
  const rawAllowlist = input.allowlist ?? [];
  const filteredAllowlist =
    input.route === 'OfficialBinaryRoute'
      ? rawAllowlist.filter((k) => !isScrubbedOfficialKey(k))
      : [...rawAllowlist];

  const cleanBase: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (input.route === 'OfficialBinaryRoute' && isScrubbedOfficialKey(k)) {
      continue;
    }
    cleanBase[k] = v;
  }

  const out = buildSafeChildEnv(cleanBase, filteredAllowlist);

  // Explicit D4 custom endpoint env is only applied when explicitly authorized (never leaked from parent env).
  if (input.endpointEnv && (input.route !== 'OfficialBinaryRoute' || input.allowEndpointOverlay)) {
    for (const [k, v] of Object.entries(input.endpointEnv)) {
      if (typeof v === 'string') {
        out[k] = v;
      }
    }
  }

  if (input.route === 'OfficialBinaryRoute' && !input.allowEndpointOverlay) {
    for (const k of Object.keys(out)) {
      if (SCRUBBED_KEY_SET.has(k.toUpperCase())) {
        delete out[k];
      }
    }
  }

  const iso = input.profileIsolation;
  if (iso && iso.inheritSystemDefaultCliLogins === false) {
    const cliHome = iso.profileCliHomeDir?.trim();
    if (!cliHome) {
      throw new Error('profileCliHomeDir is required when inheritSystemDefaultCliLogins is false');
    }
    const root = resolve(cliHome);
    const configDir = join(root, 'config');
    const dataDir = join(root, 'data');
    const cacheDir = join(root, 'cache');
    const appDataDir = join(root, 'appdata');
    const localAppDataDir = join(root, 'localappdata');

    if (iso.ensureDirs !== false) {
      for (const dir of [root, configDir, dataDir, cacheDir, appDataDir, localAppDataDir]) {
        mkdirSync(dir, { recursive: true });
      }
    }

    out.HOME = root;
    out.USERPROFILE = root;
    out.XDG_CONFIG_HOME = configDir;
    out.XDG_DATA_HOME = dataDir;
    out.XDG_CACHE_HOME = cacheDir;
    out.APPDATA = appDataDir;
    out.LOCALAPPDATA = localAppDataDir;
  }

  return out;
}

export interface ResolvedCliShim {
  readonly binaryPath: string;
  readonly isCmdShim: boolean;
}

/**
 * Resolves a vendor CLI binary or Windows `.cmd`/`.bat` shim without invoking a shell.
 */
export function resolveWindowsCliShim(
  candidate: string,
  options: {
    readonly harnessId?: string;
    readonly baseEnv?: Readonly<Record<string, string | undefined>>;
    readonly whichFn?: (cmd: string) => string | null;
    readonly existsFn?: (path: string) => boolean;
    readonly platform?: NodeJS.Platform;
    readonly userHome?: string;
  } = {},
): ResolvedCliShim | null {
  const whichFn = options.whichFn ?? ((c) => Bun.which(c));
  const existsFn = options.existsFn ?? existsSync;
  const platform = options.platform ?? process.platform;
  const home = options.userHome ?? options.baseEnv?.USERPROFILE ?? homedir();

  const checkHit = (hit: string | null): ResolvedCliShim | null => {
    if (!hit) return null;
    return {
      binaryPath: hit,
      isCmdShim: platform === 'win32' && /\.(cmd|bat)$/i.test(hit),
    };
  };

  const fromPath = checkHit(whichFn(candidate));
  if (fromPath) return fromPath;

  if (options.harnessId === 'opencode' && candidate === 'opencode.exe') {
    const ocBin = join(home, '.opencode', 'bin', 'opencode.exe');
    if (existsFn(ocBin)) return checkHit(ocBin);
  }

  if (platform === 'win32') {
    const localBin = join(home, '.local', 'bin', candidate);
    if (existsFn(localBin)) return checkHit(localBin);

    const appData = options.baseEnv?.APPDATA ?? join(home, 'AppData', 'Roaming');
    const npmBin = join(appData, 'npm', candidate);
    if (existsFn(npmBin)) return checkHit(npmBin);
  }

  return null;
}
