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
  /**
   * Reads the version of a manifest with `versionProbe: 'acpInitialize'`. Defaults to `runVersion`
   * when that is injected, else to an ACP `initialize` handshake.
   */
  readonly runAcpVersion?: (binaryPath: string) => Promise<string | null>;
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
 * The non-interactive login status command for an adapter-backed harness. Uses the separate
 * vendor CLI when one resolves; otherwise the adapter's own passthrough to its bundled CLI:
 * `claude-agent-acp --cli auth status --json` (a bare `auth status` would start ACP; verified:
 * 0.117.1) and `codex-acp cli login status` (verified: 2.14.0).
 */
export function vendorAuthStatusCommand(
  harnessId: 'claude-code' | 'codex',
  adapterPath: string,
  vendorCliPath: string | null,
): { readonly binaryPath: string; readonly args: readonly string[] } {
  if (harnessId === 'claude-code') {
    return vendorCliPath
      ? { binaryPath: vendorCliPath, args: ['auth', 'status', '--json'] }
      : { binaryPath: adapterPath, args: ['--cli', 'auth', 'status', '--json'] };
  }
  return vendorCliPath
    ? { binaryPath: vendorCliPath, args: ['login', 'status'] }
    : { binaryPath: adapterPath, args: ['cli', 'login', 'status'] };
}

/**
 * Version read for ACP adapters with no `--version` flag: starts the adapter, sends one
 * `initialize` request (protocol v1) and returns `agentInfo.version`. The process is always
 * killed afterwards; no session is opened and nothing is sent beyond `initialize`.
 */
function createDefaultRunAcpVersion(
  baseEnv: Readonly<Record<string, string | undefined>>,
): (binaryPath: string) => Promise<string | null> {
  const safeEnv = buildSafeChildEnv(baseEnv, []);
  return async (binaryPath: string) => {
    let proc: ReturnType<typeof Bun.spawn> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binaryPath);
      const cmd = isCmdShim ? windowsCmdExe() : binaryPath;
      const args = isCmdShim ? ['/d', '/c', binaryPath] : [];
      const child = Bun.spawn([cmd, ...args], {
        env: safeEnv as Record<string, string>,
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'ignore',
        windowsHide: true,
      });
      proc = child;
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), VERSION_TIMEOUT_MS);
      });
      await child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: 1, clientCapabilities: {} },
        })}\n`,
      );
      await child.stdin.flush();
      const read = (async (): Promise<string | null> => {
        const decoder = new TextDecoder();
        let buffer = '';
        for await (const chunk of child.stdout) {
          buffer += decoder.decode(chunk, { stream: true });
          for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line) continue;
            let msg: { id?: unknown; result?: { agentInfo?: { version?: unknown } } };
            try {
              msg = JSON.parse(line) as typeof msg;
            } catch {
              continue;
            }
            if (msg.id !== 1) continue;
            const version = msg.result?.agentInfo?.version;
            return typeof version === 'string' ? version : null;
          }
        }
        return null;
      })();
      return await Promise.race([read, timeout]);
    } catch {
      return null;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (proc) {
        const pid = proc.pid;
        const child = proc;
        void terminateProcessTree(pid).finally(() => {
          try {
            child.kill();
          } catch {
            // Process already exited.
          }
        });
      }
    }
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
      // `claude-agent-acp` is the ACP stdio adapter; auth status lives on the `claude` CLI.
      const cmd = vendorAuthStatusCommand(
        harnessId,
        binaryPath,
        resolveAuthCli(['claude.cmd', 'claude.exe', 'claude'], harnessId),
      );
      const res = await runCliCommand(cmd.binaryPath, cmd.args, safeEnv);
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
      const cmd = vendorAuthStatusCommand(
        harnessId,
        binaryPath,
        resolveAuthCli(['codex.cmd', 'codex.exe', 'codex'], harnessId),
      );
      const res = await runCliCommand(cmd.binaryPath, cmd.args, safeEnv);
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
  const runAcpVersion =
    options.runAcpVersion ?? options.runVersion ?? createDefaultRunAcpVersion(baseEnv);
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

      const rawVersion =
        manifest.versionProbe === 'acpInitialize'
          ? await runAcpVersion(resolvedPath)
          : await runVersion(resolvedPath);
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
      // An adapter for a vendor-owned login is certified only on a confirmed vendor CLI login.
      if (
        authState === 'auth_required' ||
        (manifest.requiresVendorLogin === true && authState !== 'authenticated')
      ) {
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
