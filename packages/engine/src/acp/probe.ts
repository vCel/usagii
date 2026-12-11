import { homedir } from 'node:os';
import { ACP_CERTIFIABLE_HARNESS_IDS, type HarnessBlockerCode } from '@usagii/shared';
import { resolveWindowsCliShim } from '../process/env-sanitizer';
import { windowsCmdExe } from '../process/windows-cmd';
import { compareSemver, type HarnessRegistry } from './registry';
import { buildSafeChildEnv, terminateProcessTree } from './transport/process-tree';

const SEMVER_RE = /\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?/;
const VERSION_TIMEOUT_MS = 3_000;

export type HarnessAuthProbeState = 'authenticated' | 'auth_required' | 'unknown';

export interface ProbeOutcome {
  readonly harnessId: string;
  readonly state: 'available' | 'unavailable';
  readonly blocker: HarnessBlockerCode | null;
  readonly verifiedVersion: string | null;
  readonly binaryPath: string | null;
}

export interface ProbeHarnessesOptions {
  readonly resolveBinary?: (candidate: string, harnessId: string) => string | null;
  readonly runVersion?: (binaryPath: string) => Promise<string | null>;
  readonly checkAuth?: (harnessId: string, binaryPath: string) => Promise<HarnessAuthProbeState>;
  readonly todayIso?: () => string;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
}

/** Extracts the first semantic version token from CLI `--version` output. */
export function extractSemver(raw: string): string | null {
  const match = SEMVER_RE.exec(raw);
  return match ? match[0] : null;
}

function defaultResolveBinary(
  candidate: string,
  harnessId: string,
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  return (
    resolveWindowsCliShim(candidate, { harnessId, baseEnv, userHome: homedir() })?.binaryPath ??
    null
  );
}

async function runCliCommand(
  binaryPath: string,
  cliArgs: readonly string[],
  safeEnv: Readonly<Record<string, string>>,
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binaryPath);
    const cmd = isCmdShim ? windowsCmdExe() : binaryPath;
    const args = isCmdShim ? ['/d', '/c', binaryPath, ...cliArgs] : [...cliArgs];
    const proc = Bun.spawn([cmd, ...args], {
      env: safeEnv as Record<string, string>,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    });
    let timedOut = false;
    timer = setTimeout(() => {
      timedOut = true;
      // Kill the whole tree: a cmd shim or launcher leaves the real CLI running if only it dies.
      void terminateProcessTree(proc.pid).finally(() => {
        try {
          proc.kill();
        } catch {
          // Process already exited.
        }
      });
    }, VERSION_TIMEOUT_MS);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) return null;
    return { exitCode, stdout, stderr };
  } catch {
    return null;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function createDefaultRunVersion(
  baseEnv: Readonly<Record<string, string | undefined>>,
): (binaryPath: string) => Promise<string | null> {
  const safeEnv = buildSafeChildEnv(baseEnv, []);
  return async (binaryPath: string) => {
    const result = await runCliCommand(binaryPath, ['--version'], safeEnv);
    if (result?.exitCode !== 0) {
      return null;
    }
    return `${result.stdout}\n${result.stderr}`.trim();
  };
}

/**
 * Checks login state strictly via official non-interactive vendor CLI status subcommands.
 * Never reads or parses credential/token files; returns `'unknown'` when uncertain.
 */
function createDefaultCheckAuth(
  baseEnv: Readonly<Record<string, string | undefined>>,
): (harnessId: string, binaryPath: string) => Promise<HarnessAuthProbeState> {
  const safeEnv = buildSafeChildEnv(baseEnv, []);
  const resolveAuthCli = (candidates: readonly string[], harnessId: string): string | null => {
    for (const candidate of candidates) {
      const hit = defaultResolveBinary(candidate, harnessId, baseEnv);
      if (hit) return hit;
    }
    return null;
  };
  return async (harnessId, binaryPath) => {
    if (harnessId === 'claude-code') {
      // `claude-agent-acp` is the ACP stdio adapter; auth status lives on the `claude` CLI when present.
      const authBin =
        resolveAuthCli(['claude.cmd', 'claude.exe', 'claude'], harnessId) ?? binaryPath;
      const res = await runCliCommand(authBin, ['auth', 'status', '--json'], safeEnv);
      if (!res) return 'unknown';
      const combined = `${res.stdout}\n${res.stderr}`.trim();
      try {
        const parsed = JSON.parse(res.stdout) as { loggedIn?: unknown };
        if (parsed.loggedIn === true) return 'authenticated';
        if (parsed.loggedIn === false) return 'auth_required';
      } catch {
        if (/not logged in|logged out|please run.*login/i.test(combined)) {
          return 'auth_required';
        }
      }
      return 'unknown';
    }
    if (harnessId === 'codex') {
      const authBin = resolveAuthCli(['codex.cmd', 'codex.exe', 'codex'], harnessId) ?? binaryPath;
      const res = await runCliCommand(authBin, ['login', 'status'], safeEnv);
      if (!res) return 'unknown';
      if (res.exitCode === 0) return 'authenticated';
      if (/not logged in|logged out|run\s+codex\s+login/i.test(`${res.stdout}\n${res.stderr}`)) {
        return 'auth_required';
      }
      return 'unknown';
    }
    if (harnessId === 'opencode') {
      const res = await runCliCommand(binaryPath, ['auth', 'list'], safeEnv);
      if (res?.exitCode !== 0) return 'unknown';
      const output = res.stdout.trim();
      if (output.length === 0 || /0 credentials|no credentials/i.test(output)) {
        return 'auth_required';
      }
      return 'authenticated';
    }
    return 'unknown';
  };
}

/**
 * Probes installed official CLI binaries (`--version` plus official non-interactive CLI
 * auth status subcommands; never reads or harvests credential files) and promotes matching
 * harnesses in `registry` when they satisfy `minimumVersion`.
 */
export async function probeInstalledHarnesses(
  registry: HarnessRegistry,
  options: ProbeHarnessesOptions = {},
): Promise<ProbeOutcome[]> {
  const baseEnv = options.baseEnv ?? process.env;
  const resolveBinary =
    options.resolveBinary ?? ((candidate, id) => defaultResolveBinary(candidate, id, baseEnv));
  const runVersion = options.runVersion ?? createDefaultRunVersion(baseEnv);
  const checkAuth =
    options.checkAuth ??
    (options.runVersion ? async () => 'unknown' : createDefaultCheckAuth(baseEnv));
  const today = (options.todayIso ?? (() => new Date().toISOString().slice(0, 10)))();

  const manifests = registry.list();
  return Promise.all(
    manifests.map(async (manifest): Promise<ProbeOutcome> => {
      let resolvedPath: string | null = null;
      for (const candidate of manifest.executableCandidates.win32) {
        const hit = resolveBinary(candidate, manifest.harnessId);
        if (hit) {
          resolvedPath = hit;
          break;
        }
      }

      if (!resolvedPath) {
        registry.setCertification(manifest.harnessId, {
          state: 'unavailable',
          blocker: 'binary_not_found',
          verifiedVersion: null,
          capabilityTestDate: null,
        });
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'binary_not_found',
          verifiedVersion: null,
          binaryPath: null,
        };
      }

      const rawVersion = await runVersion(resolvedPath);
      const parsedVersion = rawVersion ? extractSemver(rawVersion) : null;
      const isCertifiable =
        ACP_CERTIFIABLE_HARNESS_IDS.has(manifest.harnessId) ||
        manifest.harnessId.startsWith('custom:');

      if (!parsedVersion && isCertifiable) {
        registry.setCertification(manifest.harnessId, {
          state: 'unavailable',
          blocker: 'uncertified_build',
          verifiedVersion: null,
          capabilityTestDate: null,
        });
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'uncertified_build',
          verifiedVersion: null,
          binaryPath: resolvedPath,
        };
      }

      if (
        parsedVersion &&
        manifest.minimumVersion !== null &&
        compareSemver(parsedVersion, manifest.minimumVersion) < 0
      ) {
        registry.setCertification(manifest.harnessId, {
          state: 'unavailable',
          blocker: 'version_unsupported',
          verifiedVersion: parsedVersion,
          capabilityTestDate: today,
        });
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'version_unsupported',
          verifiedVersion: parsedVersion,
          binaryPath: resolvedPath,
        };
      }

      const authState = await checkAuth(manifest.harnessId, resolvedPath);
      if (authState === 'auth_required') {
        registry.setCertification(
          manifest.harnessId,
          {
            state: 'unavailable',
            blocker: 'auth_required',
            verifiedVersion: parsedVersion,
            capabilityTestDate: parsedVersion ? today : null,
          },
          resolvedPath,
        );
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'auth_required',
          verifiedVersion: parsedVersion,
          binaryPath: resolvedPath,
        };
      }

      if (!isCertifiable) {
        registry.setCertification(
          manifest.harnessId,
          {
            state: 'unavailable',
            blocker: 'route_undocumented',
            verifiedVersion: parsedVersion,
            capabilityTestDate: parsedVersion ? today : null,
          },
          resolvedPath,
        );
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'route_undocumented',
          verifiedVersion: parsedVersion,
          binaryPath: resolvedPath,
        };
      }

      if (!parsedVersion) {
        registry.setCertification(manifest.harnessId, {
          state: 'unavailable',
          blocker: 'uncertified_build',
          verifiedVersion: null,
          capabilityTestDate: null,
        });
        return {
          harnessId: manifest.harnessId,
          state: 'unavailable',
          blocker: 'uncertified_build',
          verifiedVersion: null,
          binaryPath: resolvedPath,
        };
      }

      registry.setCertification(
        manifest.harnessId,
        {
          state: 'available',
          blocker: null,
          verifiedVersion: parsedVersion,
          capabilityTestDate: today,
        },
        resolvedPath,
      );
      return {
        harnessId: manifest.harnessId,
        state: 'available',
        blocker: null,
        verifiedVersion: parsedVersion,
        binaryPath: resolvedPath,
      };
    }),
  );
}
