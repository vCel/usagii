/**
 * Adapted from Stably AI Orca (`stablyai/orca`, MIT License):
 * `src/main/pty/process-retirement/windows-process-tree-kill.ts`,
 * paired with Usagii's Windows/WSL path classifier (`packages/engine/src/wsl/`).
 */

import { dlopen, FFIType } from 'bun:ffi';
import { type ChildProcess, execFile } from 'node:child_process';
import { join } from 'node:path';
import { buildDistroArgv } from '../../wsl/cli';
import { classifyPath, PathError } from '../../wsl/paths';

const WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS = 5_000;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
const EXTENDED_LIMIT_INFO_BYTES = 144;
const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION = 1;
/** `JOBOBJECT_BASIC_ACCOUNTING_INFORMATION`: 4 x LARGE_INTEGER, then 4 x DWORD counters. */
const BASIC_ACCOUNTING_INFO_BYTES = 48;
const BASIC_ACCOUNTING_ACTIVE_PROCESSES_OFFSET = 40;
const PROCESS_SET_QUOTA_AND_TERMINATE = 0x0101;

function loadKernel32JobSymbols() {
  return dlopen('kernel32.dll', {
    CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
    SetInformationJobObject: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
    AssignProcessToJobObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    TerminateJobObject: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    QueryInformationJobObject: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  }).symbols;
}

let cachedJobSymbols: ReturnType<typeof loadKernel32JobSymbols> | undefined;

function jobSymbols() {
  cachedJobSymbols ??= loadKernel32JobSymbols();
  return cachedJobSymbols;
}

export interface ProcessTreeGuard {
  terminate(): boolean;
  close(): void;
  /**
   * Live processes still in the job (the root and every descendant), or `null` when the count
   * cannot be read (query failure, or the handle was already released).
   */
  activeProcessCount?(): number | null;
  /**
   * Pins the job handle so {@link activeProcessCount} stays readable after `terminate()` /
   * `close()`; both still kill every process in the job while pinned. The handle is released
   * once it is closed and every pin was released. Returns the (idempotent) release function.
   */
  retain?(): () => void;
}

/**
 * Binds a Windows child process to an anonymous Win32 Job Object configured with
 * `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, giving both sub-10ms tree termination and
 * kernel-enforced zero-orphan cleanup if the parent engine exits unexpectedly. `retain()` pins
 * the handle so `activeProcessCount()` (`JobObjectBasicAccountingInformation.ActiveProcesses`)
 * can confirm every job member exited after `terminate()` / `close()` killed them.
 */
export function attachProcessTreeGuard(
  pid: number,
  deps: { readonly platform?: NodeJS.Platform } = {},
): ProcessTreeGuard | null {
  if (!Number.isInteger(pid) || pid <= 0) {
    return null;
  }
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32') {
    return null;
  }

  let jobHandle: ReturnType<ReturnType<typeof loadKernel32JobSymbols>['CreateJobObjectW']> = null;
  try {
    const k32 = jobSymbols();
    jobHandle = k32.CreateJobObjectW(null, null);
    if (!jobHandle) {
      return null;
    }

    const limitBuf = Buffer.alloc(EXTENDED_LIMIT_INFO_BYTES);
    limitBuf.writeUInt32LE(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 16);
    if (
      k32.SetInformationJobObject(
        jobHandle,
        JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
        limitBuf,
        EXTENDED_LIMIT_INFO_BYTES,
      ) === 0
    ) {
      k32.CloseHandle(jobHandle);
      return null;
    }

    const procHandle = k32.OpenProcess(PROCESS_SET_QUOTA_AND_TERMINATE, 0, pid);
    if (!procHandle) {
      k32.CloseHandle(jobHandle);
      return null;
    }

    const assigned = k32.AssignProcessToJobObject(jobHandle, procHandle);
    k32.CloseHandle(procHandle);
    if (assigned === 0) {
      k32.CloseHandle(jobHandle);
      return null;
    }

    let closed = false;
    let released = false;
    let pins = 0;
    const handle = jobHandle;
    const releaseIfUnpinned = (): void => {
      if (released || !closed || pins > 0) return;
      released = true;
      k32.CloseHandle(handle);
    };
    return {
      terminate(): boolean {
        if (closed) return true;
        closed = true;
        const ok = k32.TerminateJobObject(handle, 1) !== 0;
        releaseIfUnpinned();
        return ok;
      },
      close(): void {
        if (closed) return;
        closed = true;
        // A pinned handle stays open, so kill the job's processes explicitly: closing must keep
        // its KILL_ON_JOB_CLOSE meaning for every survivor.
        if (pins > 0) k32.TerminateJobObject(handle, 1);
        releaseIfUnpinned();
      },
      activeProcessCount(): number | null {
        if (released) return null;
        const info = Buffer.alloc(BASIC_ACCOUNTING_INFO_BYTES);
        const ok = k32.QueryInformationJobObject(
          handle,
          JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION,
          info,
          BASIC_ACCOUNTING_INFO_BYTES,
          null,
        );
        return ok === 0 ? null : info.readUInt32LE(BASIC_ACCOUNTING_ACTIVE_PROCESSES_OFFSET);
      },
      retain(): () => void {
        if (released) return () => undefined;
        pins += 1;
        let done = false;
        return () => {
          if (done) return;
          done = true;
          pins -= 1;
          releaseIfUnpinned();
        };
      },
    };
  } catch {
    if (jobHandle) {
      try {
        jobSymbols().CloseHandle(jobHandle);
      } catch {
        // Ignore cleanup errors.
      }
    }
    return null;
  }
}

const SAFE_RUNTIME_ENV_KEYS = [
  'SYSTEMROOT',
  'SystemRoot',
  'COMSPEC',
  'ComSpec',
  'WINDIR',
  'windir',
  'TEMP',
  'TMP',
  'LOCALAPPDATA',
  'APPDATA',
  'USERPROFILE',
  'HOME',
  'PATH',
  'Path',
  'PATHEXT',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'LANG',
  'LC_ALL',
  'TERM',
  'COLORTERM',
  'WSLENV',
] as const;

export interface SafeSpawnSpec {
  readonly kind: 'windows' | 'wsl';
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  readonly distro?: string;
}

/** Secret-looking variable names (keys, tokens, passwords, cookies, sessions, credentials). */
export const SECRET_ENV_NAME_RE = /(?:key|token|secret|pass|auth|cookie|cred|bearer|session|priv)/i;
/** Socket/helper pointers whose names trip the secret heuristic but carry no credential value. */
export const NON_SECRET_ENV_NAMES: ReadonlySet<string> = new Set([
  'SSH_AUTH_SOCK',
  'SSH_ASKPASS',
  'GIT_ASKPASS',
  'GPG_AGENT_INFO',
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_SESSION_TYPE',
  'XDG_SESSION_ID',
  'SESSIONNAME',
]);

/** True for env names on the secret denylist (`SECRET_ENV_NAME_RE` minus known non-secrets). */
export function isSecretEnvName(name: string): boolean {
  if (NON_SECRET_ENV_NAMES.has(name.toUpperCase())) return false;
  return SECRET_ENV_NAME_RE.test(name);
}

export interface BuildSafeChildEnvOptions {
  /**
   * Called for each override that was refused (secret-named key outside the allowlist). Defaults
   * to a `console.warn` when `NODE_ENV` is `development` or `test`, and to silence otherwise.
   */
  readonly onRejectedOverride?: (key: string) => void;
}

function defaultRejectedOverrideSink(key: string): void {
  const mode = process.env.NODE_ENV;
  if (mode === 'development' || mode === 'test') {
    console.warn(`[buildSafeChildEnv] refused secret-named override "${key}" (not allowlisted)`);
  }
}

/**
 * Filters parent environment down to minimal OS execution keys plus explicit manifest allowlist
 * keys, never forwarding secret/token/cookie variables the caller did not ask for.
 *
 * Overrides are explicit by definition, so they are applied even when their key is not in the
 * allowlist, with one exception: a secret-named key (`isSecretEnvName`) is only accepted when the
 * allowlist names it too. Refused overrides are reported through `onRejectedOverride`, never
 * silently dropped. The inherited `baseEnv` is still filtered to the runtime keys + allowlist.
 */
export function buildSafeChildEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
  allowlist: readonly string[],
  overrides: Readonly<Record<string, string>> = {},
  options: BuildSafeChildEnvOptions = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of SAFE_RUNTIME_ENV_KEYS) {
    const val = baseEnv[key];
    if (typeof val === 'string' && val.length > 0) {
      out[key] = val;
    }
  }
  for (const key of allowlist) {
    const val = baseEnv[key];
    if (typeof val === 'string' && val.length > 0) {
      out[key] = val;
    }
  }
  const onRejected = options.onRejectedOverride ?? defaultRejectedOverrideSink;
  for (const [k, v] of Object.entries(overrides)) {
    if (typeof v !== 'string') continue;
    if (!allowlist.includes(k) && isSecretEnvName(k)) {
      onRejected(k);
      continue;
    }
    out[k] = v;
  }
  return out;
}

/**
 * Resolves subprocess spawn coordinates matching the worktree's owning OS environment
 * (native Windows for local Windows roots, `wsl.exe -d <distro> --cd ...` for WSL roots).
 */
export function buildWorktreeSpawnSpec(input: {
  readonly worktreeRoot: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly distro?: string;
}): SafeSpawnSpec {
  const classified = classifyPath(input.worktreeRoot);
  if (classified.kind === 'windows') {
    return {
      kind: 'windows',
      command: input.command,
      args: [...input.args],
      cwd: classified.path,
    };
  }
  if (classified.kind === 'wsl') {
    return {
      kind: 'wsl',
      command: 'wsl.exe',
      args: [
        '-d',
        classified.distro,
        '--cd',
        classified.linuxPath,
        ...buildDistroArgv(classified.distro, [input.command, ...input.args]).slice(2),
      ],
      cwd: undefined,
      distro: classified.distro,
    };
  }
  if (classified.kind === 'posix' && input.distro) {
    return {
      kind: 'wsl',
      command: 'wsl.exe',
      args: [
        '-d',
        input.distro,
        '--cd',
        classified.path,
        ...buildDistroArgv(input.distro, [input.command, ...input.args]).slice(2),
      ],
      cwd: undefined,
      distro: input.distro,
    };
  }
  throw new PathError('unsupported_path', 'worktree root must be Windows local or WSL path');
}

export interface TerminateTreeDeps {
  readonly platform?: NodeJS.Platform;
  /** Windows root; defaults to `%SystemRoot%` (then `%windir%`) from the engine's environment. */
  readonly systemRoot?: string;
  readonly execFileImpl?: typeof execFile;
  readonly killFn?: (pid: number, signal: NodeJS.Signals) => boolean;
  /** Liveness probe; defaults to `process.kill(pid, 0)` (works on Windows and POSIX). */
  readonly isAlive?: (pid: number) => boolean;
}

/** How a termination attempt reached the process. */
export type KillMethod =
  | 'already-exited'
  | 'job-object'
  | 'taskkill'
  | 'process-group'
  | 'pid-signal'
  | 'none';

export interface TerminateTreeResult {
  readonly ok: boolean;
  readonly method: KillMethod;
}

/**
 * Resolves `taskkill.exe` under `%SystemRoot%\System32` (falling back to `%windir%`). Only if the
 * engine runs without either variable does it use the stock `C:\Windows` location, so the binary is
 * never looked up through `PATH` or the current directory.
 */
export function resolveTaskkillPath(
  systemRoot?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const root =
    systemRoot ?? env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? env.WINDIR ?? 'C:\\Windows';
  return join(root, 'System32', 'taskkill.exe');
}

/** True when `pid` names a live process (`EPERM` counts as alive: it exists, we just can't signal it). */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException | undefined)?.code === 'EPERM';
  }
}

/**
 * Terminates a process tree and reports how: Windows `taskkill /T /F`; POSIX `SIGKILL` to the
 * process group (`kill(-pid)`), which only exists when the child was spawned as a group leader
 * (`detached: true`), so the pid itself is always signalled as well.
 */
export function terminateProcessTreeDetailed(
  rootPid: number,
  deps: TerminateTreeDeps = {},
): Promise<TerminateTreeResult> {
  if (!Number.isInteger(rootPid) || rootPid <= 0) {
    return Promise.resolve({ ok: false, method: 'none' });
  }
  const platform = deps.platform ?? process.platform;
  if (platform === 'win32') {
    const run = deps.execFileImpl ?? execFile;
    const taskkillPath = resolveTaskkillPath(deps.systemRoot);
    return new Promise<TerminateTreeResult>((resolve) => {
      run(
        taskkillPath,
        ['/pid', String(rootPid), '/T', '/F'],
        {
          timeout: WINDOWS_PROCESS_TREE_KILL_TIMEOUT_MS,
          windowsHide: true,
        },
        (error) => {
          resolve({ ok: error === null, method: 'taskkill' });
        },
      );
    });
  }

  const killFn = deps.killFn ?? ((pid: number, sig: NodeJS.Signals) => process.kill(pid, sig));
  let groupKilled = false;
  try {
    killFn(-rootPid, 'SIGKILL');
    groupKilled = true;
  } catch {
    // Not a group leader (spawned without `detached`), or the group is already gone.
  }
  let pidKilled = false;
  try {
    killFn(rootPid, 'SIGKILL');
    pidKilled = true;
  } catch {
    // Already exited (or killed with its group above).
  }
  if (groupKilled) return Promise.resolve({ ok: true, method: 'process-group' });
  if (pidKilled) return Promise.resolve({ ok: true, method: 'pid-signal' });
  return Promise.resolve({ ok: false, method: 'none' });
}

/**
 * Terminates a child process and all of its descendants safely across Windows (`taskkill /T /F`)
 * and POSIX process groups. Resolves `true` when the kill was delivered.
 */
export async function terminateProcessTree(
  rootPid: number,
  deps: TerminateTreeDeps = {},
): Promise<boolean> {
  return (await terminateProcessTreeDetailed(rootPid, deps)).ok;
}

export interface KillAndReapDeps extends TerminateTreeDeps {
  readonly job?: ProcessTreeGuard | null;
  /** Wait for the exit after the first attempt before probing the pid (default 1500 ms). */
  readonly reapTimeoutMs?: number;
  /** Wait after the single escalation before giving up (default 1000 ms). */
  readonly escalateTimeoutMs?: number;
  /** Names the process in the warning logged when it survives (e.g. `acp:opencode`). */
  readonly label?: string;
  /** Warning sink for a surviving process; defaults to `console.warn`. */
  readonly onWarning?: (message: string) => void;
}

export interface KillResult {
  /** False only when the pid was still alive after the escalation: a possible orphan. */
  readonly exited: boolean;
  readonly pid: number | undefined;
  /** First termination path used. */
  readonly method: KillMethod;
  /** Set when the first attempt left the pid alive and the escalation ran. */
  readonly escalation?: KillMethod;
}

/**
 * Closes stdio, terminates the child process tree, waits for the exit, and reports whether the
 * process is really gone. If the pid survives the first attempt (Job Object / taskkill / group
 * `SIGKILL`), it escalates once (`taskkill /T /F` on Windows, `SIGKILL` to group and pid on POSIX);
 * if it still survives it logs a warning and returns `exited: false`. Never throws.
 *
 * @primitive killAndReapProcess
 * @invariants
 * - Resolves only after an exit event or an OS liveness probe; `exited: false` means a live pid.
 * - At most one escalation; the Job Object (if any) is terminated even when the root already exited.
 * @consumers `AcpAdapter.teardownProcess`, `WorktreeBroker` terminals, `ProcessRunner.requestStop`
 */
export async function killAndReapProcess(
  child: Pick<ChildProcess, 'pid' | 'stdin' | 'stdout' | 'stderr' | 'kill' | 'once' | 'exitCode'>,
  deps: KillAndReapDeps = {},
): Promise<KillResult> {
  const pid = child.pid;
  let exitSeen = child.exitCode !== null;
  if (!exitSeen) {
    child.once('exit', () => {
      exitSeen = true;
    });
  }
  const waitForExit = (ms: number): Promise<boolean> =>
    exitSeen
      ? Promise.resolve(true)
      : new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(exitSeen), ms);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve(true);
          });
        });

  try {
    child.stdin?.destroy();
  } catch {
    // Ignore already destroyed stdin.
  }
  child.stdout?.destroy();
  child.stderr?.destroy();

  const signalChild = (): boolean => {
    try {
      return child.kill('SIGKILL');
    } catch {
      return false;
    }
  };

  // The job is terminated even when the child already exited: it still owns any grandchildren.
  const terminatedByJob = deps.job ? deps.job.terminate() : false;
  let method: KillMethod = 'already-exited';
  if (!exitSeen) {
    method = 'none';
    if (terminatedByJob) {
      method = 'job-object';
    } else if (pid) {
      const res = await terminateProcessTreeDetailed(pid, deps);
      if (res.ok) method = res.method;
    }
    if (child.exitCode === null && signalChild() && method === 'none') {
      method = 'pid-signal';
    }
  }

  const isAlive = deps.isAlive ?? isPidAlive;
  const stillRunning = async (ms: number): Promise<boolean> => {
    if (await waitForExit(ms)) return false;
    // No exit event yet: ask the OS. A missing pid means the process never started.
    return pid !== undefined && isAlive(pid);
  };

  let exited = !(await stillRunning(deps.reapTimeoutMs ?? 1_500));
  let escalation: KillMethod | undefined;
  if (!exited && pid !== undefined) {
    const res = await terminateProcessTreeDetailed(pid, deps);
    escalation = res.ok ? res.method : 'none';
    signalChild();
    exited = !(await stillRunning(deps.escalateTimeoutMs ?? 1_000));
    if (!exited) {
      const warn = deps.onWarning ?? ((m: string) => console.warn(m));
      warn(
        `[process-tree] ${deps.label ?? 'child process'} (pid ${pid}) survived termination ` +
          `(${method}, then ${escalation}); it may be orphaned`,
      );
    }
  }
  deps.job?.close();
  return {
    exited,
    pid,
    method,
    ...(escalation !== undefined ? { escalation } : {}),
  };
}
