import { dlopen, FFIType } from 'bun:ffi';
import { type ChildProcess, spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';
import {
  attachProcessTreeGuard,
  buildWorktreeSpawnSpec,
  killAndReapProcess,
  type ProcessTreeGuard,
  terminateProcessTree,
} from '../acp/transport/process-tree';
import { windowsCmdExe } from './windows-cmd';

/**
 * @primitive ProcessRunner
 * @invariants
 * - Binds every Windows child process to an anonymous Win32 Job Object with
 *   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` so `requestStop()` terminates the entire descendant tree
 *   within the `<250ms` p95 abort SLA.
 * - Persists `(pid, processStartTime)` records atomically via `ProcessLedgerStore` (single-writer
 *   engine daemon, unique per-write temp file + `fsync` before atomic rename) and verifies the
 *   kernel creation FILETIME before reaping orphans on daemon restart, preventing PID-reuse kills.
 * - Wraps `.cmd`/`.bat` shims via the system-directory `cmd.exe` (`windowsCmdExe`, never `ComSpec`; `/d /s /c`) with `windowsVerbatimArguments`
 *   and cmd metacharacter escaping (rejecting `\r`, `\n`, and `\0` to prevent command injection),
 *   and routes WSL worktrees through `wsl.exe -d <distro> --cd <linuxPath>`.
 * - `windowsVerbatimArguments: true` (Windows specs only) passes a caller-quoted command line
 *   unescaped; it is ignored for WSL / POSIX spawns.
 * @consumers `main.ts` (single instance created at boot + `reapOrphans()`), `DurableChatService` ->
 *   `AcpAdapter` (injected via `DurableChatOptions.processRunner`), `createProcessRunnerExec`
 */

export interface ManagedProcessIdentity {
  readonly pid: number;
  readonly processStartTime: string;
  readonly label?: string;
  readonly spawnedAt: number;
}

export interface ProcessRunnerSpawnInput {
  readonly worktreeRoot: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly distro?: string;
  readonly label?: string;
  readonly stdio?: ['pipe' | 'ignore', 'pipe' | 'ignore', 'pipe' | 'ignore'];
  /**
   * Windows only: pass `args` to the child unquoted (Node's `windowsVerbatimArguments`). For a
   * caller that already built a `cmd.exe /d /s /c "<line>"` command line, so `cmd.exe` receives
   * embedded double quotes as typed instead of backslash-escaped.
   */
  readonly windowsVerbatimArguments?: boolean;
  /** POSIX only: spawn as a process-group leader (`detached: true`) so group kills reach descendants. */
  readonly detached?: boolean;
}

export interface ManagedChildHandle {
  readonly process: ChildProcess;
  readonly identity: ManagedProcessIdentity | null;
  readonly job: ProcessTreeGuard | null;
  requestStop(): Promise<void>;
}

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

function loadKernel32TimeSymbols() {
  return dlopen('kernel32.dll', {
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
    GetProcessTimes: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  }).symbols;
}

let cachedTimeSymbols: ReturnType<typeof loadKernel32TimeSymbols> | undefined;

function timeSymbols() {
  cachedTimeSymbols ??= loadKernel32TimeSymbols();
  return cachedTimeSymbols;
}

/**
 * Queries the OS process creation timestamp for `pid` as a canonical unsigned decimal string
 * (Win32 100ns `FILETIME` on Windows; `null` on non-Windows or if `pid` is dead).
 */
export function queryProcessStartTime(
  pid: number,
  deps: { readonly platform?: NodeJS.Platform } = {},
): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32') return null;

  try {
    const k32 = timeSymbols();
    const handle = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (!handle) return null;
    try {
      const creation = Buffer.alloc(8);
      const exit = Buffer.alloc(8);
      const kernel = Buffer.alloc(8);
      const user = Buffer.alloc(8);
      if (k32.GetProcessTimes(handle, creation, exit, kernel, user) === 0) {
        return null;
      }
      const low = BigInt(creation.readUInt32LE(0));
      const high = BigInt(creation.readUInt32LE(4));
      return ((high << 32n) | low).toString(10);
    } finally {
      k32.CloseHandle(handle);
    }
  } catch {
    return null;
  }
}

/**
 * Atomic JSON persistence store for active `(pid, processStartTime)` child records.
 * Assumes a single engine daemon writer per ledger path; each `save()` writes to a unique
 * temp file, calls `fsyncSync`, and atomically renames into place.
 */
export class ProcessLedgerStore {
  private writeSeq = 0;

  constructor(private readonly ledgerPath: string) {}

  load(): ManagedProcessIdentity[] {
    if (!existsSync(this.ledgerPath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.ledgerPath, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is ManagedProcessIdentity =>
          typeof item === 'object' &&
          item !== null &&
          typeof item.pid === 'number' &&
          Number.isInteger(item.pid) &&
          item.pid > 0 &&
          typeof item.processStartTime === 'string' &&
          item.processStartTime.length > 0 &&
          typeof item.spawnedAt === 'number',
      );
    } catch {
      return [];
    }
  }

  save(entries: readonly ManagedProcessIdentity[]): void {
    mkdirSync(dirname(this.ledgerPath), { recursive: true });
    this.writeSeq += 1;
    const tmpPath = `${this.ledgerPath}.${process.pid}.${this.writeSeq}.tmp`;
    const payload = JSON.stringify(entries);
    let fd: number | undefined;
    try {
      fd = openSync(tmpPath, 'w');
      writeSync(fd, payload, undefined, 'utf8');
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(tmpPath, this.ledgerPath);
    } catch (err) {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // best-effort close
        }
      }
      try {
        unlinkSync(tmpPath);
      } catch {
        // best-effort cleanup
      }
      throw err;
    }
  }

  register(entry: ManagedProcessIdentity): void {
    const current = this.load();
    if (
      current.some(
        (item) => item.pid === entry.pid && item.processStartTime === entry.processStartTime,
      )
    ) {
      return;
    }
    current.push(entry);
    this.save(current);
  }

  unregister(pid: number, processStartTime?: string): void {
    const current = this.load();
    const next = current.filter(
      (item) =>
        item.pid !== pid ||
        (processStartTime !== undefined && item.processStartTime !== processStartTime),
    );
    if (next.length !== current.length) {
      this.save(next);
    }
  }
}

const CMD_META_RE = /[()!^"<>&|;, %]/g;

function hasForbiddenCmdControlChar(value: string): boolean {
  return value.includes('\r') || value.includes('\n') || value.includes('\0');
}

function escapeCmdMeta(value: string): string {
  return value.replace(CMD_META_RE, '^$&');
}

function escapeCmdArg(arg: string): string {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
  return escapeCmdMeta(quoted);
}

function buildCmdShimCommandLine(shimPath: string, args: readonly string[]): string {
  if (hasForbiddenCmdControlChar(shimPath)) {
    throw new Error('Windows .cmd/.bat shim path must not contain CR, LF, or NUL');
  }
  for (const arg of args) {
    if (hasForbiddenCmdControlChar(arg)) {
      throw new Error('Windows .cmd/.bat shim arguments must not contain CR, LF, or NUL');
    }
  }
  const escapedShim = escapeCmdMeta(shimPath);
  if (args.length === 0) return `"${escapedShim}"`;
  return `"${escapedShim} ${args.map(escapeCmdArg).join(' ')}"`;
}

export interface ProcessRunnerOptions {
  readonly ledger?: ProcessLedgerStore;
  readonly spawnImpl?: typeof spawn;
  readonly queryStartTime?: (pid: number) => string | null;
  readonly terminateTree?: (pid: number) => Promise<boolean>;
  readonly attachJob?: (pid: number) => ProcessTreeGuard | null;
  readonly platform?: NodeJS.Platform;
  readonly now?: () => number;
}

/**
 * Supervises worktree-scoped child processes with Windows Job Objects and `(pid, startTime)`
 * orphan reaping across daemon restarts.
 */
export class ProcessRunner {
  private readonly spawnImpl: typeof spawn;
  private readonly queryStartTime: (pid: number) => string | null;
  private readonly terminateTree: (pid: number) => Promise<boolean>;
  private readonly attachJob: (pid: number) => ProcessTreeGuard | null;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => number;
  private readonly ledger?: ProcessLedgerStore;

  constructor(options: ProcessRunnerOptions = {}) {
    this.ledger = options.ledger;
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.platform = options.platform ?? process.platform;
    this.queryStartTime =
      options.queryStartTime ?? ((pid) => queryProcessStartTime(pid, { platform: this.platform }));
    this.terminateTree =
      options.terminateTree ?? ((pid) => terminateProcessTree(pid, { platform: this.platform }));
    this.attachJob =
      options.attachJob ?? ((pid) => attachProcessTreeGuard(pid, { platform: this.platform }));
    this.now = options.now ?? (() => Date.now());
  }

  spawnManaged(input: ProcessRunnerSpawnInput): ManagedChildHandle {
    const spec = buildWorktreeSpawnSpec({
      worktreeRoot: input.worktreeRoot,
      command: input.command,
      args: input.args,
      distro: input.distro,
    });

    const isWinCmdShim =
      this.platform === 'win32' && spec.kind === 'windows' && /\.(cmd|bat)$/i.test(spec.command);
    const command = isWinCmdShim ? windowsCmdExe() : spec.command;
    const args = isWinCmdShim
      ? ['/d', '/s', '/c', buildCmdShimCommandLine(spec.command, spec.args)]
      : [...spec.args];

    const proc = this.spawnImpl(command, args, {
      cwd: spec.cwd,
      env: { ...input.env },
      stdio: input.stdio ?? ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(input.detached && this.platform !== 'win32' ? { detached: true } : {}),
      ...(isWinCmdShim || (input.windowsVerbatimArguments && spec.kind === 'windows')
        ? { windowsVerbatimArguments: true }
        : {}),
    });

    const job = proc.pid ? this.attachJob(proc.pid) : null;
    let identity: ManagedProcessIdentity | null = null;
    // Only a real kernel start time can be verified on restart; never persist a pseudo-identity
    // that could never match (or, worse, match a reused PID).
    const startTime = proc.pid ? this.queryStartTime(proc.pid) : null;
    if (proc.pid && startTime) {
      identity = {
        pid: proc.pid,
        processStartTime: startTime,
        ...(input.label ? { label: input.label } : {}),
        spawnedAt: this.now(),
      };
      this.ledger?.register(identity);
      proc.once('exit', () => {
        if (identity) {
          this.ledger?.unregister(identity.pid, identity.processStartTime);
        }
      });
    }

    let stopPromise: Promise<void> | undefined;
    const requestStop = async (): Promise<void> => {
      if (stopPromise) return stopPromise;
      stopPromise = (async () => {
        const result = await killAndReapProcess(proc, {
          job,
          platform: this.platform,
          label: input.label ?? spec.command,
        });
        // A survivor stays in the ledger so `reapOrphans()` retries it on the next start.
        if (identity && result.exited) {
          this.ledger?.unregister(identity.pid, identity.processStartTime);
        }
      })();
      return stopPromise;
    };

    return {
      process: proc,
      identity,
      job,
      requestStop,
    };
  }

  /**
   * Verifies `(pid, processStartTime)` against live OS metadata before terminating persisted orphans,
   * then clears stale entries from the ledger.
   */
  async reapOrphans(): Promise<number> {
    if (!this.ledger) return 0;
    const entries = this.ledger.load();
    if (entries.length === 0) return 0;

    const keyOf = (e: ManagedProcessIdentity) => `${e.pid}:${e.processStartTime}`;
    const resolved = new Set<string>();
    let reaped = 0;
    for (const entry of entries) {
      const liveStartTime = this.queryStartTime(entry.pid);
      if (liveStartTime === null || liveStartTime !== entry.processStartTime) {
        resolved.add(keyOf(entry)); // dead or PID reused: stale record
        continue;
      }
      const killed = await this.terminateTree(entry.pid);
      if (killed) {
        reaped += 1;
        resolved.add(keyOf(entry));
      }
      // A failed kill stays in the ledger so the next startup retries it.
    }
    // Re-read: children registered while we awaited terminateTree must survive.
    const current = this.ledger.load();
    const next = current.filter((e) => !resolved.has(keyOf(e)));
    if (next.length !== current.length) {
      this.ledger.save(next);
    }
    return reaped;
  }
}
