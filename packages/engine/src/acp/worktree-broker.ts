import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, win32 } from 'node:path';
import { applyLineEnding, preferredLineEnding } from '../git/line-endings';
import { buildWslAutoVerifyKillScript } from '../orchestrator/auto-verify';
import { collapsePassingCheckOutput } from '../tools/output-collapser';
import type { SessionReadHashTracker } from '../tools/read-hashes';
import { classifyPath } from '../wsl/paths';
import {
  attachProcessTreeGuard,
  buildSafeChildEnv,
  buildWorktreeSpawnSpec,
  killAndReapProcess,
  type ProcessTreeGuard,
} from './transport/process-tree';

export type WorktreeBrokerErrorCode =
  | 'path_denied'
  | 'size_limit'
  | 'approval_denied'
  | 'terminal_limit'
  | 'terminal_failed'
  | 'terminal_not_found'
  | 'invalid_argument'
  /** A `writeTextFile` whose RPC signal aborted or whose broker was disposed before the write. */
  | 'write_cancelled';

/** Fixed-code worktree error; NEVER embeds raw file paths or peer stderr (R9). */
export class WorktreeBrokerError extends Error {
  readonly code: WorktreeBrokerErrorCode;

  constructor(code: WorktreeBrokerErrorCode, message = `Worktree operation blocked: ${code}`) {
    super(message);
    this.name = 'WorktreeBrokerError';
    this.code = code;
  }
}

export interface WorktreeFsPort {
  readonly realpathSync: (path: string) => string;
  readonly existsSync: (path: string) => boolean;
  readonly statSync: (path: string) => { size: number; isFile?: () => boolean };
  readonly lstatSync?: (path: string) => {
    size: number;
    isFile?: () => boolean;
    isSymbolicLink?: () => boolean;
  };
  readonly readFileSync: (path: string, encoding: 'utf8') => string;
  readonly writeFileSync: (path: string, data: string, encoding: 'utf8') => void;
  readonly mkdirSync: (path: string, opts: { recursive: boolean }) => void;
}

const DEFAULT_FS: WorktreeFsPort = {
  realpathSync: (p) => realpathSync(p),
  existsSync,
  statSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
};

function containsControlOrAds(candidate: string): boolean {
  if (candidate.includes('\0') || candidate.trim().length === 0) {
    return true;
  }
  // Reject NTFS alternate data streams (`foo.txt:stream`) while allowing drive letter `C:\`.
  const normalized = candidate.replaceAll('/', '\\');
  const firstColon = normalized.indexOf(':');
  if (firstColon === -1) {
    return false;
  }
  const hasDrivePrefix = /^[A-Za-z]:\\/.test(normalized);
  if (!hasDrivePrefix) {
    return true;
  }
  return normalized.indexOf(':', firstColon + 1) !== -1;
}

function isContained(rootReal: string, targetReal: string, isWinStyle: boolean): boolean {
  const rel = isWinStyle ? win32.relative(rootReal, targetReal) : relative(rootReal, targetReal);
  if (rel === '') {
    return true;
  }
  if (isWinStyle ? win32.isAbsolute(rel) : isAbsolute(rel)) {
    return false;
  }
  return rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../');
}

function realpathThroughExistingAncestor(target: string, fsPort: WorktreeFsPort): string {
  const missing: string[] = [];
  let cursor = target;
  while (!fsPort.existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) {
      throw new WorktreeBrokerError('path_denied');
    }
    // Host basename: a POSIX name may itself contain (or start with) a literal `\`.
    missing.unshift(basename(cursor));
    cursor = parent;
  }
  const resolvedBase = fsPort.realpathSync(cursor);
  return missing.length === 0 ? resolvedBase : resolve(resolvedBase, ...missing);
}

/**
 * Resolves and canonicalizes a candidate path strictly inside `worktreeRoot`.
 * Refuses UNC/device paths, NTFS alternate data streams, Windows<->WSL mixing,
 * lexical traversal outside root, and symlink/reparse-point targets escaping root.
 * `exact: true` keeps the name as given (no whitespace trimming) and refuses, on a native Windows
 * root, a segment ending in a space or dot, which the host would silently alias to another name.
 */
export function resolveContainedPath(
  worktreeRoot: string,
  candidatePath: string,
  options: {
    readonly forWrite?: boolean;
    readonly fs?: WorktreeFsPort;
    readonly exact?: boolean;
  } = {},
): string {
  if (containsControlOrAds(candidatePath)) {
    throw new WorktreeBrokerError('path_denied');
  }
  const fsPort = options.fs ?? DEFAULT_FS;

  let rootClass: ReturnType<typeof classifyPath>;
  try {
    rootClass = classifyPath(worktreeRoot);
  } catch {
    throw new WorktreeBrokerError('path_denied');
  }
  if (rootClass.kind === 'unc') {
    throw new WorktreeBrokerError('path_denied');
  }

  const normalizedCandidate = options.exact ? candidatePath : candidatePath.trim();
  if (
    options.exact &&
    rootClass.kind === 'windows' &&
    normalizedCandidate
      .split(/[\\/]/)
      .some((seg) => seg !== '' && seg !== '.' && seg !== '..' && /[. ]$/.test(seg))
  ) {
    // NTFS strips trailing spaces/dots: `foo.txt ` would name `foo.txt`.
    throw new WorktreeBrokerError('path_denied');
  }
  const isWinRoot = rootClass.kind === 'windows' || rootClass.kind === 'wsl';

  if (normalizedCandidate.startsWith('\\\\') || /^\/\/[^/]/.test(normalizedCandidate)) {
    // Reject UNC / device paths; WSL candidates must strictly share the exact same WSL root.
    if (rootClass.kind === 'wsl') {
      try {
        const candClass = classifyPath(normalizedCandidate);
        if (candClass.kind !== 'wsl' || candClass.distro !== rootClass.distro) {
          throw new WorktreeBrokerError('path_denied');
        }
      } catch {
        throw new WorktreeBrokerError('path_denied');
      }
    } else {
      throw new WorktreeBrokerError('path_denied');
    }
  }

  // Reject cross-environment POSIX absolute paths on Windows roots and Windows paths on POSIX roots.
  if (normalizedCandidate.startsWith('/') && rootClass.kind === 'windows') {
    throw new WorktreeBrokerError('path_denied');
  }
  if (/^[A-Za-z]:[\\/]/.test(normalizedCandidate) && rootClass.kind === 'posix') {
    throw new WorktreeBrokerError('path_denied');
  }

  let rootReal: string;
  try {
    rootReal = fsPort.realpathSync(worktreeRoot);
  } catch {
    throw new WorktreeBrokerError('path_denied');
  }

  const lexicalTarget = resolve(worktreeRoot, normalizedCandidate);
  if (!isContained(rootReal, lexicalTarget, isWinRoot)) {
    // Also check relative to lexical worktreeRoot first in case root is symlinked itself.
    if (!isContained(resolve(worktreeRoot), lexicalTarget, isWinRoot)) {
      throw new WorktreeBrokerError('path_denied');
    }
  }

  let targetReal: string;
  try {
    targetReal = options.forWrite
      ? realpathThroughExistingAncestor(lexicalTarget, fsPort)
      : fsPort.realpathSync(lexicalTarget);
  } catch (err) {
    if (err instanceof WorktreeBrokerError) throw err;
    throw new WorktreeBrokerError('path_denied');
  }

  if (!isContained(rootReal, targetReal, isWinRoot)) {
    throw new WorktreeBrokerError('path_denied');
  }
  return targetReal;
}

/**
 * True when `safePath` (canonical, contained) has a `.git` segment relative to the worktree root.
 * Windows normalises trailing dots/spaces (`.git.`, `.git `) and 8.3 aliases (`GIT~1`), so those count too.
 */
function touchesGitDir(rootReal: string, safePath: string, isWinStyle: boolean): boolean {
  const rel = isWinStyle ? win32.relative(rootReal, safePath) : relative(rootReal, safePath);
  return rel
    .split(/[\\/]+/)
    .map((seg) => (isWinStyle ? seg.replace(/[. ]+$/, '') : seg).toLowerCase())
    .some((seg) => seg === '.git' || (isWinStyle && /^git~\d+$/.test(seg)));
}

const MAX_APPROVAL_DETAIL_CHARS = 512;

function clipDetail(detail: string): string {
  return detail.length > MAX_APPROVAL_DETAIL_CHARS
    ? `${detail.slice(0, MAX_APPROVAL_DETAIL_CHARS - 1)}…`
    : detail;
}

/** A token whose boundary a space-joined command line cannot preserve. */
const BOUNDARY_UNSAFE_TOKEN_RE = /[\s"'`]/;

/** A line break: a shell command separator that rule matching normalises into a space. */
const LINE_BREAK_RE = /[\r\n]/;

/** POSIX shells, matching the wrapper set `permission-rules` unwraps (`(ba|z|da|k|fi|a)?sh`). */
const POSIX_SHELL_BASE_RE = /^(?:ba|z|da|k|fi|a)?sh$/;
/** Option flags allowed before the `-c` flag of a provable POSIX shell call (no option values). */
const POSIX_PRE_FLAG_RE = /^-[eilx]+$/;
/** The command-source flag of a provable POSIX shell call (`-c`, `-lc`, `-ec`, …). */
const POSIX_C_FLAG_RE = /^-[eilx]*c[eilx]*$/;
/**
 * Characters a native Windows launch cannot carry into an MSYS / Cygwin shell unchanged: the
 * child re-parses its command line with its own quoting, escaping and glob rules.
 */
const NATIVE_WINDOWS_SCRIPT_UNSAFE_RE = /["'\\*?[{~]/;
/** Options `wsl.exe` takes with a value, mirroring `permission-rules`' `unwrapWsl`. */
const WSL_VALUE_OPTIONS = new Set(['-d', '--distribution', '-u', '--user', '--cd']);

function boundaryUnsafe(token: string): boolean {
  return token.length === 0 || BOUNDARY_UNSAFE_TOKEN_RE.test(token);
}

/**
 * `sh [-l…] -c <script>` with exactly one argument after the `-c` flag, so the shell's command
 * source is that single argument and nothing becomes a positional parameter (`$0`, `$1`…). The
 * joined line `sh -c <script>` then unwraps (permission-rules) to exactly the script the shell
 * runs. A script that starts with a quote is refused: rule matching strips one outer quote pair.
 */
function isProvablePosixShellCall(args: readonly string[], nativeWindows: boolean): boolean {
  if (args.length < 2) return false;
  const script = args[args.length - 1] as string;
  const cFlag = args[args.length - 2] as string;
  if (!POSIX_C_FLAG_RE.test(cFlag)) return false;
  if (!args.slice(0, -2).every((flag) => POSIX_PRE_FLAG_RE.test(flag))) return false;
  const trimmed = script.trim();
  if (trimmed.length === 0 || trimmed[0] === '"' || trimmed[0] === "'") return false;
  return !(nativeWindows && NATIVE_WINDOWS_SCRIPT_UNSAFE_RE.test(script));
}

/**
 * `pwsh [-flags] -Command|-c <words…>`: PowerShell joins every argument after `-Command` with a
 * space and parses the result, so the joined line equals its command source as long as each
 * argument survives the launch's quoting unchanged: nothing before `-Command` is boundary-unsafe
 * and nothing after it holds a `"` (whitespace-only arguments are wrapped in plain quotes, which
 * both sides split identically).
 */
function isProvablePowerShellCall(args: readonly string[]): boolean {
  const idx = args.findIndex((arg) => {
    const lower = arg.toLowerCase();
    return lower === '-c' || lower === '-command';
  });
  if (idx < 0) return !args.some(boundaryUnsafe);
  if (args.slice(0, idx).some(boundaryUnsafe)) return false;
  const rest = args.slice(idx + 1);
  return rest.length > 0 && rest[0] !== '-' && !rest.some((arg) => arg.includes('"'));
}

/**
 * True when the space-joined `command args…` line used for permission-rule matching cannot be
 * proven to equal what the broker actually spawns (no shell; executable and arguments stay
 * separate argv entries). Such a call is evaluated as opaque, so a scoped `allow` rule never
 * authorises it (deny / ask still match the joined line). Fail-closed: a call is non-ambiguous
 * only when
 * - the executable is non-empty and has no whitespace / quotes, and no argument holds a CR / LF
 *   (rule matching collapses it to a space, so `sh -c 'echo OK\nrm x'` would read as one `echo`);
 * - a POSIX shell (`sh`, `bash`, `zsh`, …) has the exact shape `[-flags] -c <script>` with a
 *   single argument after `-c` (later arguments are positional parameters, not command source,
 *   so `sh -c ls extra` runs `ls`, not `ls extra`); on native Windows (`nativeWindows`, the
 *   default) the script also holds no quote, backslash, glob or `~` character, because the MSYS /
 *   Cygwin runtime re-parses its command line with rules that differ from the joined text;
 * - `cmd` never gets an exemption for boundary-unsafe arguments: the launch quotes arguments with
 *   `\"` escapes cmd does not understand, so its command line differs from the joined text;
 * - `pwsh` / `powershell` follow {@link isProvablePowerShellCall};
 * - `wsl` has only boundary-safe arguments, recognised options, and an inner argv that is itself
 *   non-ambiguous (checked as a Linux argv);
 * - any other executable has only boundary-safe arguments (non-empty, no whitespace / quotes).
 */
export function isAmbiguousTerminalArgv(
  command: string,
  args: readonly string[],
  options: { readonly nativeWindows?: boolean } = {},
): boolean {
  const nativeWindows = options.nativeWindows ?? true;
  if (command.length === 0 || BOUNDARY_UNSAFE_TOKEN_RE.test(command)) return true;
  if (args.some((arg) => LINE_BREAK_RE.test(arg))) return true;
  const base = (command.split(/[\\/]/).pop() ?? command).toLowerCase().replace(/\.exe$/, '');
  if (POSIX_SHELL_BASE_RE.test(base)) return !isProvablePosixShellCall(args, nativeWindows);
  if (base === 'pwsh' || base === 'powershell') return !isProvablePowerShellCall(args);
  if (args.some(boundaryUnsafe)) return true;
  if (base === 'wsl') {
    for (let i = 0; i < args.length; i += 1) {
      const lower = (args[i] as string).toLowerCase();
      if (lower === '--' || lower === '-e' || lower === '--exec') {
        const inner = args.slice(i + 1);
        return (
          inner.length > 0 &&
          isAmbiguousTerminalArgv(inner[0] as string, inner.slice(1), {
            nativeWindows: false,
          })
        );
      }
      if (WSL_VALUE_OPTIONS.has(lower)) {
        i += 1;
        continue;
      }
      if (lower.startsWith('-')) return true;
      return isAmbiguousTerminalArgv(args[i] as string, args.slice(i + 1), {
        nativeWindows: false,
      });
    }
  }
  return false;
}

export type MutationKind = 'fs.write' | 'terminal.exec';

/**
 * Provisional state `onBeforeWrite` prepared for one write (e.g. a turn checkpoint that is not yet
 * a real baseline). The broker calls exactly one of the two: `commit` synchronously once the write
 * was attempted (it passed the final cancellation check), `cancel` (awaited, errors swallowed)
 * when the write is abandoned after `onBeforeWrite` ran.
 */
export interface WritePreparation {
  readonly commit?: () => void;
  readonly cancel?: () => Promise<void> | void;
}

export interface WorktreeBrokerOptions {
  readonly worktreeRoot: string;
  /**
   * Approval gate. `toolKey` is the stable grant key (`fs/write_text_file`, `terminal/create`);
   * `detail` is the worktree-relative path or the command line, clipped for display in the prompt;
   * `subject` is the same value unclipped, for declarative permission rule matching.
   * `options.signal` aborts with the harness request (the gate cancels its pending approval);
   * `options.opaqueSubject` marks a subject that cannot represent the operation exactly (a
   * terminal argv whose executable / argument boundaries are lost by joining), so a scoped `allow`
   * rule must never authorise it.
   */
  readonly authorizeMutation: (
    kind: MutationKind,
    toolKey: string,
    detail?: string,
    subject?: string,
    options?: { readonly signal?: AbortSignal; readonly opaqueSubject?: boolean },
  ) => Promise<boolean>;
  /**
   * Optional read gate (declarative `Read(...)` rules), called with the contained,
   * worktree-relative path before any byte is read. `false` → `approval_denied`. Absent → reads
   * stay ungated (the historical behaviour).
   */
  readonly authorizeRead?: (relPath: string, signal?: AbortSignal) => Promise<boolean>;
  /**
   * Runs after approval and before the write. May return a {@link WritePreparation}: the broker
   * commits it only once the write is actually attempted and cancels it when a stop wins.
   */
  readonly onBeforeWrite?: (
    safePath: string,
  ) => Promise<WritePreparation | undefined> | Promise<void> | WritePreparation | undefined | void;
  /**
   * Called after a `terminal/create` is approved and before it spawns, with the command line.
   * May return a {@link WritePreparation}: the broker commits it once spawn starts and cancels it
   * when a stop or pre-spawn check prevents spawning.
   */
  readonly onBeforeTerminal?: (
    commandLine: string,
  ) => Promise<WritePreparation | undefined> | Promise<void> | WritePreparation | undefined | void;
  /** Keep existing CRLF/LF (else `.editorconfig`) on `fs/write_text_file`. Default true. */
  readonly preserveLineEndings?: boolean;
  readonly fs?: WorktreeFsPort;
  readonly spawnImpl?: typeof spawn;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly envAllowlist?: readonly string[];
  readonly maxFileBytes?: number;
  readonly maxTerminalOutputBytes?: number;
  readonly maxActiveTerminals?: number;
  readonly readHashTracker?: SessionReadHashTracker;
  readonly sessionKey?: string;
  readonly collapsePassingChecks?: boolean;
  /**
   * Runs `wsl.exe <args>` for the Linux-side teardown sweep of a terminal launched through WSL;
   * resolves `true` only when it exited 0 in time. Default: `execFile('wsl.exe', …)` (4 s).
   */
  readonly runWsl?: (args: readonly string[]) => Promise<boolean>;
  /**
   * Delays before each retry of a failed Linux-side sweep. Once spent without a sweep confirming
   * every tagged Linux process gone, the terminal stays a survivor (rewinds keep waiting).
   * Default 250 ms … 4 s.
   */
  readonly wslSweepRetryDelaysMs?: readonly number[];
}

/** The variable `buildWslAutoVerifyKillScript` matches in each Linux process's environment. */
const WSL_RUN_TOKEN_ENV = 'USAGII_AUTO_VERIFY_RUN_ID';

/** A terminal launched through `wsl.exe`: its Linux descendants carry `token` in their env. */
interface WslTerminalTag {
  readonly token: string;
  readonly distro: string | undefined;
}

const defaultRunWsl = (args: readonly string[]): Promise<boolean> =>
  new Promise<boolean>((done) => {
    execFile('wsl.exe', [...args], { timeout: 4_000, windowsHide: true }, (err) => done(!err));
  });

interface ManagedTerminal {
  readonly id: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly proc: ChildProcess;
  readonly job: ProcessTreeGuard | null;
  readonly chunks: Buffer[];
  totalBytes: number;
  truncated: boolean;
  exitCode: number | null;
  signal: string | null;
  reaping?: boolean;
  readonly exited: Promise<{ exitCode: number | null; signal: string | null }>;
  /** Set for a launch through `wsl.exe` (a WSL root): the Job Object cannot see Linux children. */
  readonly wsl?: WslTerminalTag;
}

const DEFAULT_MAX_FILE_BYTES = 512 * 1024;
const DEFAULT_MAX_TERMINAL_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_MAX_ACTIVE_TERMINALS = 4;

/**
 * Worktree-scoped `fs/*` and `terminal/*` broker enforcing containment, symlink
 * canonicalization, mutation approval gates, and size bounds without leaking paths.
 * @primitive WorktreeBroker
 * @invariants
 * - Every path is contained in `worktreeRoot` (`resolveContainedPath`); `.git` writes are denied.
 * - Every mutation passes `authorizeMutation`; `onBeforeWrite(safePath)` runs after approval and
 *   before the write, `onBeforeTerminal(commandLine)` after approval and before the spawn.
 * - `writeTextFile` keeps the file's dominant CRLF/LF style, else `.editorconfig` `end_of_line`,
 *   else writes the content as sent (`preserveLineEndings`, default true).
 * - `maxFileBytes` bounds the UTF-8 bytes actually written (after line-ending conversion); an
 *   oversized write throws `size_limit` before approval, `onBeforeWrite` or any disk change.
 * - `terminalCreate` never spawns once its RPC `signal` aborts or `disposeAll()` runs (epoch check
 *   before and after `onBeforeTerminal`); a spawned terminal is registered synchronously, so
 *   `disposeAll()` always kills it.
 * - `writeTextFile` likewise never writes once its RPC `signal` aborts or `disposeAll()` runs
 *   (checked before and after `onBeforeWrite`): it throws `write_cancelled` instead. The
 *   `WritePreparation` `onBeforeWrite` returned is cancelled then, and committed (synchronously,
 *   with no await between the final check and the write) only once the write is attempted.
 * - `disposeAll()` resolves only after every terminal reap it started *and* every reap a concurrent
 *   `terminalRelease` / `terminalKill` started (a release unregisters the terminal before its reap
 *   finishes). A terminal whose process survived termination stays counted in
 *   `survivingTerminalCount` until its process exits (or a later reap confirms it), and
 *   `whenNoSurvivingTerminals()` resolves once none is left, so callers (rewind holds) wait for the
 *   last possible writer instead of treating the worktree as quiescent or blocking it forever.
 * - A terminal launched through `wsl.exe` (WSL root) carries a per-terminal run token in its
 *   Linux environment (`USAGII_AUTO_VERIFY_RUN_ID`, forwarded via `WSLENV`). From the start of its
 *   reap it counts as a survivor until a `buildWslAutoVerifyKillScript` sweep taken after the
 *   `wsl.exe` host exited confirms no tagged Linux process is left (retried per
 *   `wslSweepRetryDelaysMs`; when every retry fails it stays a survivor). The sweep's documented
 *   limits apply (it cannot see processes of another user, and a double fork racing both passes
 *   can escape it).
 * @consumers `AcpAdapter`, `CheckpointManager` (via `DurableChatService` hooks), `TurnCheckpointStore`
 */
export class WorktreeBroker {
  private readonly worktreeRoot: string;
  private readonly authorizeMutation: WorktreeBrokerOptions['authorizeMutation'];
  private readonly authorizeRead?: WorktreeBrokerOptions['authorizeRead'];
  private readonly onBeforeWrite?: WorktreeBrokerOptions['onBeforeWrite'];
  private readonly onBeforeTerminal?: WorktreeBrokerOptions['onBeforeTerminal'];
  private readonly preserveLineEndings: boolean;
  private readonly fsPort: WorktreeFsPort;
  private readonly spawnImpl: typeof spawn;
  private readonly baseEnv: Readonly<Record<string, string | undefined>>;
  private readonly envAllowlist: readonly string[];
  private readonly maxFileBytes: number;
  private readonly maxTerminalOutputBytes: number;
  private readonly maxActiveTerminals: number;
  private readonly readHashTracker?: SessionReadHashTracker;
  private readonly sessionKey: string;
  private readonly collapsePassingChecks: boolean;
  private readonly terminals = new Map<string, ManagedTerminal>();
  /** Reaps still running, including those of terminals already removed from `terminals`. */
  private readonly pendingReaps = new Set<Promise<void>>();
  /** Terminals whose process survived its last reap (possible orphans still writing). */
  private readonly survivingTerminals = new Set<ManagedTerminal>();
  /**
   * WSL terminals being torn down whose Linux descendants no sweep (taken after the `wsl.exe`
   * host exited) has yet confirmed gone. They count as survivors.
   */
  private readonly wslUnswept = new Set<ManagedTerminal>();
  private readonly runWsl: (args: readonly string[]) => Promise<boolean>;
  private readonly wslSweepRetryDelaysMs: readonly number[];
  /** Resolvers waiting for `survivingTerminals` and `wslUnswept` to become empty. */
  private survivorWaiters: (() => void)[] = [];
  private pendingTerminalSlots = 0;
  private disposeEpoch = 0;
  private nextTerminalNum = 1;

  /** Exited terminals stay readable until released but no longer count toward the cap. */
  private runningTerminalCount(): number {
    let n = 0;
    for (const term of this.terminals.values()) {
      if (term.exitCode === null && term.signal === null) n += 1;
    }
    return n;
  }

  constructor(options: WorktreeBrokerOptions) {
    this.worktreeRoot = options.worktreeRoot;
    this.authorizeMutation = options.authorizeMutation;
    this.authorizeRead = options.authorizeRead;
    this.onBeforeWrite = options.onBeforeWrite;
    this.onBeforeTerminal = options.onBeforeTerminal;
    this.preserveLineEndings = options.preserveLineEndings ?? true;
    this.fsPort = options.fs ?? DEFAULT_FS;
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.baseEnv = options.baseEnv ?? {};
    this.envAllowlist = options.envAllowlist ?? [];
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.maxTerminalOutputBytes =
      options.maxTerminalOutputBytes ?? DEFAULT_MAX_TERMINAL_OUTPUT_BYTES;
    this.maxActiveTerminals = options.maxActiveTerminals ?? DEFAULT_MAX_ACTIVE_TERMINALS;
    this.readHashTracker = options.readHashTracker;
    this.sessionKey = options.sessionKey ?? options.worktreeRoot;
    this.collapsePassingChecks = options.collapsePassingChecks ?? false;
    this.runWsl = options.runWsl ?? defaultRunWsl;
    this.wslSweepRetryDelaysMs = options.wslSweepRetryDelaysMs ?? [250, 500, 1_000, 2_000, 4_000];
  }

  async readTextFile(
    input: {
      readonly path: string;
      readonly line?: number;
      readonly limit?: number;
    },
    options?: { readonly signal?: AbortSignal },
  ): Promise<{ readonly content: string }> {
    const signal = options?.signal;
    if (signal?.aborted) {
      throw new WorktreeBrokerError('approval_denied');
    }
    const safePath = resolveContainedPath(this.worktreeRoot, input.path, {
      forWrite: false,
      fs: this.fsPort,
    });
    if (input.line !== undefined && (!Number.isSafeInteger(input.line) || input.line < 1)) {
      throw new WorktreeBrokerError('invalid_argument');
    }
    if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 0)) {
      throw new WorktreeBrokerError('invalid_argument');
    }
    if (this.authorizeRead) {
      const { rootReal, isWinStyle } = this.rootInfo();
      const relPath = isWinStyle
        ? win32.relative(rootReal, safePath)
        : relative(rootReal, safePath);
      if (!(await this.authorizeRead(relPath || input.path, signal))) {
        throw new WorktreeBrokerError('approval_denied');
      }
      if (signal?.aborted) {
        throw new WorktreeBrokerError('approval_denied');
      }
      // Revalidate containment & identity after awaiting approval so a concurrent symlink swap
      // cannot redirect the approved read to a different target.
      const rechecked = resolveContainedPath(this.worktreeRoot, input.path, {
        forWrite: false,
        fs: this.fsPort,
      });
      if (rechecked !== safePath) {
        throw new WorktreeBrokerError('path_denied');
      }
    }
    let raw: string;
    if (this.fsPort === DEFAULT_FS) {
      const fd = openSync(safePath, 'r');
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) {
          throw new WorktreeBrokerError('path_denied');
        }
        if (stat.size > this.maxFileBytes) {
          throw new WorktreeBrokerError('size_limit');
        }
        const buf = Buffer.allocUnsafe(stat.size);
        let offset = 0;
        while (offset < stat.size) {
          const n = readSync(fd, buf, offset, stat.size - offset, offset);
          if (n <= 0) break;
          offset += n;
        }
        raw = buf.subarray(0, offset).toString('utf8');
      } finally {
        try {
          closeSync(fd);
        } catch {
          // ignore close errors
        }
      }
    } else {
      const stat = this.fsPort.statSync(safePath);
      if (stat.size > this.maxFileBytes) {
        throw new WorktreeBrokerError('size_limit');
      }
      raw = this.fsPort.readFileSync(safePath, 'utf8');
    }
    if (Buffer.byteLength(raw, 'utf8') > this.maxFileBytes) {
      throw new WorktreeBrokerError('size_limit');
    }
    if (input.line === undefined && input.limit === undefined) {
      if (this.readHashTracker) {
        const { rootReal, isWinStyle } = this.rootInfo();
        const relPath = isWinStyle
          ? win32.relative(rootReal, safePath)
          : relative(rootReal, safePath);
        const tracked = this.readHashTracker.processRead({
          sessionKey: this.sessionKey,
          filePath: relPath || input.path,
          content: raw,
        });
        return { content: tracked.content };
      }
      return { content: raw };
    }
    const lines = raw.split(/\r?\n/);
    const startIdx = (input.line ?? 1) - 1;
    const slice =
      input.limit !== undefined
        ? lines.slice(startIdx, startIdx + input.limit)
        : lines.slice(startIdx);
    return { content: slice.join('\n') };
  }

  private rootInfo(): { rootReal: string; isWinStyle: boolean } {
    try {
      const kind = classifyPath(this.worktreeRoot).kind;
      return {
        rootReal: this.fsPort.realpathSync(this.worktreeRoot),
        isWinStyle: kind === 'windows' || kind === 'wsl',
      };
    } catch {
      throw new WorktreeBrokerError('path_denied');
    }
  }

  async writeTextFile(
    input: {
      readonly path: string;
      readonly content: string;
    },
    options?: { readonly signal?: AbortSignal },
  ): Promise<Record<string, never>> {
    const epoch = this.disposeEpoch;
    const assertNotStopped = (): void => {
      if (options?.signal?.aborted || this.disposeEpoch !== epoch) {
        throw new WorktreeBrokerError('write_cancelled');
      }
    };
    assertNotStopped();
    if (Buffer.byteLength(input.content, 'utf8') > this.maxFileBytes) {
      throw new WorktreeBrokerError('size_limit');
    }
    const safePath = resolveContainedPath(this.worktreeRoot, input.path, {
      forWrite: true,
      fs: this.fsPort,
    });
    const { rootReal, isWinStyle } = this.rootInfo();
    // `.git/hooks`, `.git/config` or a worktree's `.git` pointer file = code execution on next git op.
    if (touchesGitDir(rootReal, safePath, isWinStyle)) {
      throw new WorktreeBrokerError('path_denied');
    }
    // LF -> CRLF can double the byte length: cap the bytes actually written, before any prompt,
    // checkpoint or write, so an oversized write leaves the existing file untouched.
    const content = this.withPreservedLineEndings(rootReal, safePath, input.content);
    if (Buffer.byteLength(content, 'utf8') > this.maxFileBytes) {
      throw new WorktreeBrokerError('size_limit');
    }
    const relPath = isWinStyle ? win32.relative(rootReal, safePath) : relative(rootReal, safePath);
    const allowed = await this.authorizeMutation(
      'fs.write',
      'fs/write_text_file',
      clipDetail(relPath),
      relPath,
      options?.signal ? { signal: options.signal } : undefined,
    );
    if (!allowed) {
      throw new WorktreeBrokerError('approval_denied');
    }
    assertNotStopped();
    const prep = (await this.onBeforeWrite?.(safePath)) || undefined;
    // The (async) checkpoint capture may outlast a stop: never write after it, and drop only what
    // this write prepared (the preparation decides whether another mutation already uses it).
    if (options?.signal?.aborted || this.disposeEpoch !== epoch) {
      try {
        await prep?.cancel?.();
      } catch {
        // Cleanup is best effort; the write is refused either way.
      }
      throw new WorktreeBrokerError('write_cancelled');
    }
    try {
      const parent = dirname(safePath);
      if (!this.fsPort.existsSync(parent)) {
        this.fsPort.mkdirSync(parent, { recursive: true });
      }
    } catch (err) {
      try {
        await prep?.cancel?.();
      } catch {
        // Best-effort cleanup; surface the mkdir failure.
      }
      throw err;
    }
    try {
      this.fsPort.writeFileSync(safePath, content, 'utf8');
    } finally {
      // Committed once writeFileSync starts: a failed write may still have modified the file.
      try {
        prep?.commit?.();
      } catch {
        // Bookkeeping only; never turns a finished write into an error.
      }
    }
    return {};
  }

  /**
   * Keeps the file's existing CRLF/LF style (else `.editorconfig` `end_of_line`) so an agent that
   * sends LF never flips a CRLF file wholesale. Mixed or unknown styles are written as sent.
   */
  private withPreservedLineEndings(rootReal: string, safePath: string, content: string): string {
    if (!this.preserveLineEndings || !content.includes('\n')) return content;
    let existing: string | null = null;
    try {
      if (this.fsPort.existsSync(safePath)) {
        // Only a bounded regular file: a FIFO/device would block the synchronous read.
        const st = this.fsPort.statSync(safePath);
        if ((!st.isFile || st.isFile()) && st.size <= this.maxFileBytes) {
          existing = this.fsPort.readFileSync(safePath, 'utf8');
        }
      }
    } catch {
      existing = null;
    }
    const eol = preferredLineEnding({
      rootDir: rootReal,
      absPath: safePath,
      existing,
      fs: this.fsPort,
    });
    return eol ? applyLineEnding(content, eol) : content;
  }

  async terminalCreate(
    input: {
      readonly command: string;
      readonly args?: readonly string[];
      readonly cwd?: string;
      readonly outputByteLimit?: number;
    },
    options?: { readonly signal?: AbortSignal },
  ): Promise<{ readonly terminalId: string }> {
    const epoch = this.disposeEpoch;
    const assertNotStopped = (): void => {
      if (options?.signal?.aborted || this.disposeEpoch !== epoch) {
        throw new WorktreeBrokerError('terminal_failed');
      }
    };
    assertNotStopped();
    const targetCwd = input.cwd
      ? resolveContainedPath(this.worktreeRoot, input.cwd, { forWrite: false, fs: this.fsPort })
      : resolveContainedPath(this.worktreeRoot, '.', { forWrite: false, fs: this.fsPort });

    // Reserve the slot synchronously so concurrent creates cannot all pass the check
    // before any of them registers its terminal (the approval await yields).
    if (this.runningTerminalCount() + this.pendingTerminalSlots >= this.maxActiveTerminals) {
      throw new WorktreeBrokerError('terminal_limit');
    }
    this.pendingTerminalSlots += 1;
    let proc: ChildProcess;
    let wslTag: WslTerminalTag | undefined;
    try {
      const commandLine = [input.command, ...(input.args ?? [])].join(' ');
      // A WSL root launches through `wsl.exe --exec`, which hands the Linux side the exact argv;
      // anything else (or an unclassifiable root) is treated as a native Windows launch.
      let nativeWindows = true;
      try {
        nativeWindows = classifyPath(targetCwd).kind !== 'wsl';
      } catch {
        nativeWindows = true;
      }
      const allowed = await this.authorizeMutation(
        'terminal.exec',
        'terminal/create',
        clipDetail(commandLine),
        commandLine,
        {
          ...(options?.signal ? { signal: options.signal } : {}),
          ...(isAmbiguousTerminalArgv(input.command, input.args ?? [], { nativeWindows })
            ? { opaqueSubject: true }
            : {}),
        },
      );
      if (!allowed) {
        throw new WorktreeBrokerError('approval_denied');
      }
      assertNotStopped();
      const prep = (await this.onBeforeTerminal?.(commandLine)) || undefined;
      let spec: ReturnType<typeof buildWorktreeSpawnSpec>;
      let childEnv: Record<string, string>;
      try {
        assertNotStopped();
        spec = buildWorktreeSpawnSpec({
          worktreeRoot: targetCwd,
          command: input.command,
          args: input.args ?? [],
        });
        childEnv = buildSafeChildEnv(this.baseEnv, this.envAllowlist);
        if (spec.kind === 'wsl') {
          // Tag every Linux descendant (the Windows Job Object cannot see them) so teardown can
          // sweep them with the auto-verify kill script, which matches this variable.
          wslTag = { token: `usagii-term-${randomUUID()}`, distro: spec.distro };
          childEnv[WSL_RUN_TOKEN_ENV] = wslTag.token;
          const wslEnvKey =
            Object.keys(childEnv).find((k) => k.toLowerCase() === 'wslenv') ?? 'WSLENV';
          const entries = (childEnv[wslEnvKey] ?? '').split(':').filter(Boolean);
          if (!entries.some((entry) => entry.split('/')[0] === WSL_RUN_TOKEN_ENV)) {
            entries.push(WSL_RUN_TOKEN_ENV);
          }
          childEnv[wslEnvKey] = entries.join(':');
        }
      } catch (err) {
        try {
          await prep?.cancel?.();
        } catch {
          // Best-effort cleanup; surface the cancellation/spec error.
        }
        throw err;
      }
      try {
        proc = this.spawnImpl(spec.command, [...spec.args], {
          cwd: spec.cwd,
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          // On native POSIX, spawn in a dedicated process group so `killAndReapProcess` can
          // terminate surviving descendants too (Windows uses Job Objects).
          ...(process.platform !== 'win32' ? { detached: true } : {}),
        });
      } finally {
        try {
          prep?.commit?.();
        } catch {
          // Bookkeeping only.
        }
      }
    } finally {
      this.pendingTerminalSlots -= 1;
    }
    const job = proc.pid ? attachProcessTreeGuard(proc.pid) : null;

    const id = `term-${this.nextTerminalNum++}`;
    const byteCap = Math.min(
      this.maxTerminalOutputBytes,
      input.outputByteLimit ?? this.maxTerminalOutputBytes,
    );

    let resolveExit: (res: { exitCode: number | null; signal: string | null }) => void = () => {};
    const exited = new Promise<{ exitCode: number | null; signal: string | null }>((res) => {
      resolveExit = res;
    });

    const managed: ManagedTerminal = {
      id,
      command: input.command,
      args: input.args ?? [],
      proc,
      job,
      chunks: [],
      totalBytes: 0,
      truncated: false,
      exitCode: null,
      signal: null,
      exited,
      ...(wslTag ? { wsl: wslTag } : {}),
    };

    // Keep the newest `byteCap` bytes: drop/trim from the head byte-wise, never whole-chunk only.
    const appendChunk = (chunk: Buffer): void => {
      if (byteCap <= 0) {
        managed.truncated = managed.truncated || chunk.length > 0;
        return;
      }
      const incoming = chunk.length > byteCap ? chunk.subarray(chunk.length - byteCap) : chunk;
      if (incoming !== chunk) managed.truncated = true;
      managed.chunks.push(Buffer.from(incoming));
      managed.totalBytes += incoming.length;
      while (managed.totalBytes > byteCap && managed.chunks.length > 0) {
        managed.truncated = true;
        const head = managed.chunks[0] as Buffer;
        const excess = managed.totalBytes - byteCap;
        if (head.length <= excess) {
          managed.chunks.shift();
          managed.totalBytes -= head.length;
        } else {
          managed.chunks[0] = Buffer.from(head.subarray(excess));
          managed.totalBytes -= excess;
        }
      }
    };

    proc.stdout?.on('data', (d: Buffer) => appendChunk(Buffer.from(d)));
    proc.stderr?.on('data', (d: Buffer) => appendChunk(Buffer.from(d)));
    proc.once('exit', (code, sig) => {
      // On POSIX, if this terminal is being killed/reaped, immediately reap any surviving
      // descendants in the detached process group at exit (never later on a retained handle, and
      // never on a normal shell exit so intentional background jobs are not killed prematurely).
      if (managed.reaping && process.platform !== 'win32' && proc.pid) {
        try {
          process.kill(-proc.pid, 'SIGKILL');
        } catch {
          // Process group already gone (ESRCH) or not permitted.
        }
      }
      managed.exitCode = code;
      managed.signal = sig ? String(sig) : null;
      resolveExit({ exitCode: managed.exitCode, signal: managed.signal });
    });
    proc.once('error', () => {
      managed.exitCode = -1;
      resolveExit({ exitCode: -1, signal: null });
    });

    // Bound retained output of exited-but-unreleased terminals: evict the oldest exited ones.
    const retainCap = Math.max(this.maxActiveTerminals * 4, 8);
    for (const [oldId, term] of this.terminals) {
      if (this.terminals.size < retainCap) break;
      if (term.exitCode !== null || term.signal !== null) this.terminals.delete(oldId);
    }
    this.terminals.set(id, managed);
    return { terminalId: id };
  }

  terminalOutput(terminalId: string): {
    readonly output: string;
    readonly truncated: boolean;
    readonly exitStatus: {
      readonly exitCode: number | null;
      readonly signal: string | null;
    } | null;
  } {
    const term = this.terminals.get(terminalId);
    if (!term) {
      throw new WorktreeBrokerError('terminal_not_found');
    }
    let buf = Buffer.concat(term.chunks);
    if (term.truncated) {
      // Head trimming may cut a multi-byte UTF-8 sequence: skip orphan continuation bytes.
      let start = 0;
      while (start < Math.min(3, buf.length) && ((buf[start] as number) & 0xc0) === 0x80) {
        start += 1;
      }
      buf = buf.subarray(start);
    }
    const rawOutput = buf.toString('utf8');
    const output =
      this.collapsePassingChecks && term.exitCode === 0
        ? collapsePassingCheckOutput({
            command: term.command,
            args: term.args,
            exitCode: term.exitCode,
            output: rawOutput,
          }).output
        : rawOutput;
    return {
      output,
      truncated: term.truncated,
      exitStatus:
        term.exitCode !== null || term.signal !== null
          ? { exitCode: term.exitCode, signal: term.signal }
          : null,
    };
  }

  async terminalWaitForExit(
    terminalId: string,
  ): Promise<{ readonly exitCode: number | null; readonly signal: string | null }> {
    const term = this.terminals.get(terminalId);
    if (!term) {
      throw new WorktreeBrokerError('terminal_not_found');
    }
    return term.exited;
  }

  async terminalKill(terminalId: string): Promise<Record<string, never>> {
    const term = this.terminals.get(terminalId);
    if (!term) {
      throw new WorktreeBrokerError('terminal_not_found');
    }
    // A surviving pid is logged by killAndReapProcess; the ACP reply stays `{}` either way.
    await this.reap(term);
    return {};
  }

  async terminalRelease(terminalId: string): Promise<Record<string, never>> {
    const term = this.terminals.get(terminalId);
    if (!term) {
      return {};
    }
    this.terminals.delete(terminalId);
    await this.reap(term);
    return {};
  }

  /** Terminals whose process survived termination (they may still write to the worktree). */
  get survivingTerminalCount(): number {
    let n = this.survivingTerminals.size;
    for (const term of this.wslUnswept) if (!this.survivingTerminals.has(term)) n += 1;
    return n;
  }

  /**
   * Resolves once no terminal that survived termination is still alive (immediately when there is
   * none). A survivor leaves the set when its process later exits, also after it was released; a
   * WSL terminal additionally needs a Linux-side sweep, taken after `wsl.exe` exited, that
   * confirms none of its tagged Linux descendants is left.
   */
  whenNoSurvivingTerminals(): Promise<void> {
    if (this.survivingTerminals.size === 0 && this.wslUnswept.size === 0) return Promise.resolve();
    return new Promise<void>((done) => this.survivorWaiters.push(done));
  }

  /**
   * Records `term` as a possible writer until its process really exits. Only the child's `exit`
   * event (or the exit state Node sets with it) counts: `term.exitCode` and `term.exited` also
   * settle on an `error` event, which a failed kill of a still-running child emits.
   */
  private markSurvivor(term: ManagedTerminal): void {
    const proc = term.proc as { exitCode?: number | null; signalCode?: string | null };
    const reallyExited = (): boolean =>
      (proc.exitCode ?? null) !== null ||
      (proc.signalCode ?? null) !== null ||
      term.signal !== null;
    // An exit that already happened (before this check) can never be missed.
    if (reallyExited()) {
      this.clearSurvivor(term);
      return;
    }
    if (this.survivingTerminals.has(term)) return;
    this.survivingTerminals.add(term);
    term.proc.once('exit', () => this.clearSurvivor(term));
  }

  private clearSurvivor(term: ManagedTerminal): void {
    if (!this.survivingTerminals.delete(term)) return;
    this.releaseSurvivorWaitersIfClear();
  }

  private releaseSurvivorWaitersIfClear(): void {
    if (this.survivingTerminals.size > 0 || this.wslUnswept.size > 0) return;
    const waiters = this.survivorWaiters;
    this.survivorWaiters = [];
    for (const done of waiters) done();
  }

  private sweepWslTerminal(tag: WslTerminalTag): Promise<boolean> {
    const script = buildWslAutoVerifyKillScript(tag.token);
    // `--exec`, not `--`: a login shell would expand the script's `$tok` / `$p` / `$$` first.
    const args = tag.distro
      ? ['-d', tag.distro, '--exec', 'sh', '-c', script]
      : ['--exec', 'sh', '-c', script];
    return this.runWsl(args).catch(() => false);
  }

  /**
   * Called once the `wsl.exe` host has exited: sweeps the terminal's tagged Linux descendants and
   * keeps it in `wslUnswept` until a sweep confirms none is left. The first sweep is awaited; on
   * failure the retries (`wslSweepRetryDelaysMs`) continue in the background, and once they are
   * spent the terminal stays a survivor (rewinds of this worktree keep waiting).
   */
  private async confirmWslTreeGone(term: ManagedTerminal, tag: WslTerminalTag): Promise<void> {
    const done = (): void => {
      if (this.wslUnswept.delete(term)) this.releaseSurvivorWaitersIfClear();
    };
    if (await this.sweepWslTerminal(tag)) {
      done();
      return;
    }
    void (async () => {
      for (const delay of this.wslSweepRetryDelaysMs) {
        await new Promise<void>((r) => {
          setTimeout(r, delay).unref?.();
        });
        if (await this.sweepWslTerminal(tag)) {
          done();
          return;
        }
      }
    })();
  }

  async disposeAll(): Promise<void> {
    this.disposeEpoch += 1;
    const ids = [...this.terminals.keys()];
    // Each release registers its reap synchronously, so the snapshot below includes them.
    const releases = ids.map((id) => this.terminalRelease(id));
    await Promise.all([...releases, ...this.pendingReaps]);
  }

  /** Kills and reaps `term`, tracked in `pendingReaps` until done; records a surviving process. */
  private reap(term: ManagedTerminal): Promise<void> {
    term.reaping = true;
    const wsl = term.wsl;
    // `wsl.exe` exiting does not end the Linux children it started: hold the terminal as a
    // survivor from the start of teardown until a post-exit sweep confirms them gone.
    if (wsl) this.wslUnswept.add(term);
    const run = killAndReapProcess(term.proc, { job: term.job, label: 'acp-terminal' })
      .then(async (res) => {
        if (res.exited) this.clearSurvivor(term);
        else this.markSurvivor(term);
        if (!wsl) return;
        const hostGone = !this.survivingTerminals.has(term);
        if (hostGone) {
          await this.confirmWslTreeGone(term, wsl);
          return;
        }
        // Kill what is reachable now; confirm only with a fresh sweep once the host exited.
        void this.sweepWslTerminal(wsl);
        term.proc.once('exit', () => void this.confirmWslTreeGone(term, wsl));
      })
      .catch(() => {
        // killAndReapProcess never throws; treat an unexpected failure as a possible survivor.
        this.markSurvivor(term);
        if (wsl && !this.survivingTerminals.has(term)) void this.confirmWslTreeGone(term, wsl);
        else if (wsl) term.proc.once('exit', () => void this.confirmWslTreeGone(term, wsl));
      })
      .finally(() => {
        this.pendingReaps.delete(run);
      });
    this.pendingReaps.add(run);
    return run;
  }
}
