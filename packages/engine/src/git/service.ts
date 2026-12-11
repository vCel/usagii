import { spawn } from 'node:child_process';
import type {
  GitBlameLine,
  GitCommitEntry,
  GitDiffFile,
  GitStatusEntry,
  GitWorktreeInfo,
} from '@usagii/shared';
import { buildSafeChildEnv, terminateProcessTree } from '../acp/transport/process-tree';
import { parseUnifiedDiff } from './diff-parser';
import { resolveGit, toProcessArgv } from './which-git';

export interface GitAheadBehind {
  readonly ahead: number;
  readonly behind: number;
  readonly upstream: string | null;
}

export interface GitExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /**
   * Only with `truncateOverflow`: stdout hit `maxOutputBytes`, git was stopped, and `stdout` holds
   * the first `maxOutputBytes` bytes (cut at the last newline). `exitCode` is then reported as 0.
   */
  readonly truncated?: boolean;
}

export type GitExecFn = (
  argv: readonly string[],
  options?: {
    readonly stdin?: string;
    readonly timeoutMs?: number;
    readonly maxOutputBytes?: number;
    /**
     * Opt-in for read-only output that is still useful in part (diffs for context packets):
     * instead of failing with `git_failed` past `maxOutputBytes`, stop git and return the head
     * with `truncated: true`. Never use it for output that must be complete (patches, status).
     */
    readonly truncateOverflow?: boolean;
    /**
     * Extra variables layered over the filtered child env (e.g. `GIT_INDEX_FILE` for a temporary
     * index). Windows-side only: a `wsl.exe` child does not forward them into the distro.
     */
    readonly env?: Readonly<Record<string, string>>;
  },
) => Promise<GitExecResult>;

export class GitServiceError extends Error {
  readonly code: 'invalid_worktree' | 'git_failed';

  constructor(code: 'invalid_worktree' | 'git_failed', message = code) {
    super(message);
    this.name = 'GitServiceError';
    this.code = code;
  }
}

const DEFAULT_GIT_TIMEOUT_MS = 10_000;
/** Commands that run hooks or rewrite the index/worktree get a longer budget. */
export const MUTATING_GIT_TIMEOUT_MS = 120_000;
/** Default stdout/stderr cap; exceeding it fails the command (unless `truncateOverflow`) rather than returning partial output. */
export const DEFAULT_GIT_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
/** Upper bound for a background `git fetch` so a hung remote never pins a git process. */
const BACKGROUND_FETCH_TIMEOUT_MS = 60_000;
/** Grace period after a timeout kill before the promise is force-rejected (orphaned pipes). */
const KILL_GRACE_MS = 2_000;

/**
 * The only programs `defaultGitExec` may start: Windows Git, the WSL launcher (which runs `git`
 * inside a validated distro via `buildDistroArgv`), and `git` on POSIX hosts. Request data reaches
 * the argv (repo paths, file paths after `--`), so the executable itself is pinned here rather
 * than trusted from the caller's argv.
 */
export const ALLOWED_GIT_EXECUTABLES: ReadonlySet<string> = new Set(['git.exe', 'wsl.exe', 'git']);

/**
 * @primitive defaultGitExec (production git executor)
 * @invariants Starts a process only when `argv[0]` is exactly one of `ALLOWED_GIT_EXECUTABLES`
 * (`git.exe`, `wsl.exe`, `git`); anything else rejects with `GitServiceError('git_failed')` and
 * nothing is spawned. Request data only ever reaches the arguments. Otherwise identical to
 * `runCappedProcess`: no shell, `timeoutMs`, `maxOutputBytes` and process-tree kill.
 * @consumers `GitService`, `CheckpointManager`, `WorktreeManager`, `parallel/worktrees.ts`,
 * `WorkspaceService`, `git-patch-guard.test.ts`
 */
export const defaultGitExec: GitExecFn = (argv, options = {}) => {
  const cmd = argv[0];
  if (cmd === undefined || !ALLOWED_GIT_EXECUTABLES.has(cmd)) {
    return Promise.reject(new GitServiceError('git_failed'));
  }
  return runCappedProcess(argv, options);
};

/**
 * @primitive runCappedProcess (unrestricted capped spawn)
 * @invariants Spawns `argv` directly (no shell), bounded by `timeoutMs` and `maxOutputBytes`
 * (failing rather than truncating unless `truncateOverflow`), killing the whole process tree on
 * timeout or overflow and force-settling after a grace period. It does **not** restrict the
 * executable: production code must go through `defaultGitExec`.
 * @consumers `defaultGitExec`; `git-patch-guard.test.ts` (exercises the caps with a non-git child)
 */
export const runCappedProcess: GitExecFn = (argv, options = {}) =>
  new Promise((resolve, reject) => {
    const cmd = argv[0];
    if (!cmd) {
      reject(new GitServiceError('git_failed'));
      return;
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
    const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_GIT_MAX_OUTPUT_BYTES;
    const proc = spawn(cmd, argv.slice(1), {
      env: { ...buildSafeChildEnv(process.env, []), ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;
    let aborted = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (graceTimer !== undefined) clearTimeout(graceTimer);
      fn();
    };

    // Kill git *and* descendants (hooks, wsl.exe children); `proc.kill()` alone can leave a
    // grandchild holding the pipes so `close` never fires. The grace timer guarantees settlement.
    const abort = (): void => {
      if (aborted) return;
      aborted = true;
      if (proc.pid) {
        void terminateProcessTree(proc.pid).catch(() => undefined);
      } else {
        proc.kill();
      }
      proc.stdout?.destroy();
      proc.stderr?.destroy();
      graceTimer = setTimeout(
        () => finish(() => reject(new GitServiceError('git_failed'))),
        KILL_GRACE_MS,
      );
      graceTimer.unref?.();
    };

    const timer = setTimeout(abort, timeoutMs);
    timer.unref?.();

    // `truncateOverflow`: keep the head, stop git, and resolve right away (a killed git's `close`
    // may never fire if a grandchild holds the pipes).
    const resolveTruncated = (): void => {
      if (settled) return;
      if (proc.pid) {
        void terminateProcessTree(proc.pid).catch(() => undefined);
      } else {
        proc.kill();
      }
      proc.stdout?.destroy();
      proc.stderr?.destroy();
      const head = Buffer.concat(outChunks);
      const lastNewline = head.lastIndexOf(0x0a);
      finish(() =>
        resolve({
          exitCode: 0,
          stdout: (lastNewline >= 0 ? head.subarray(0, lastNewline + 1) : head).toString('utf8'),
          stderr: Buffer.concat(errChunks).toString('utf8'),
          truncated: true,
        }),
      );
    };

    let stdoutBytes = 0;
    let stderrBytes = 0;
    proc.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      const room = maxOutputBytes - stdoutBytes;
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxOutputBytes) {
        if (options.truncateOverflow === true) {
          if (room > 0) outChunks.push(chunk.subarray(0, room));
          resolveTruncated();
          return;
        }
        abort();
        return;
      }
      outChunks.push(chunk);
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      // stderr is diagnostic only: keep a bounded head, never fail on it.
      const kept = chunk.subarray(
        0,
        Math.max(0, Math.min(maxOutputBytes, 64 * 1024) - stderrBytes),
      );
      if (kept.length) errChunks.push(kept);
      stderrBytes += kept.length;
    });
    proc.once('error', () => {
      finish(() => reject(new GitServiceError('git_failed')));
    });
    proc.once('close', (code) => {
      finish(() => {
        if (aborted) {
          reject(new GitServiceError('git_failed'));
          return;
        }
        resolve({
          exitCode: code ?? 1,
          stdout: Buffer.concat(outChunks).toString('utf8'),
          stderr: Buffer.concat(errChunks).toString('utf8'),
        });
      });
    });

    proc.stdin?.on('error', () => undefined);
    if (options.stdin !== undefined) {
      proc.stdin?.end(options.stdin, 'utf8');
    } else {
      proc.stdin?.end();
    }
  });

/** Unquotes a git C-style quoted path (`"a/sp ace\"q"`); returns plain paths unchanged. */
function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) return raw;
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] as string;
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = body[i + 1] ?? '';
    const octal = /^[0-7]{3}/.exec(body.slice(i + 1));
    if (octal) {
      bytes.push(Number.parseInt(octal[0], 8));
      i += 3;
      continue;
    }
    const map: Record<string, number> = {
      n: 10,
      t: 9,
      r: 13,
      '"': 34,
      '\\': 92,
      a: 7,
      b: 8,
      f: 12,
      v: 11,
    };
    bytes.push(map[next] ?? next.charCodeAt(0));
    i += 1;
  }
  return Buffer.from(bytes).toString('utf8');
}

const SAFE_PATCH_MODES = new Set(['100644', '100755']);

/**
 * Verifies a hunk patch only touches `filePath`: every `diff --git`/`---`/`+++` header must name it
 * (or `/dev/null`), and renames, copies, symlink/gitlink modes and binary patches are rejected.
 */
export function patchTouchesOnly(patch: string, filePath: string): boolean {
  const target = filePath.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!target || target.startsWith('/') || target.split('/').includes('..')) return false;
  let sawPlusHeader = false;
  // Remaining old/new lines of the current hunk body; body lines like `--- x` are content, not headers.
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of patch.replace(/\r\n/g, '\n').split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      const tag = line[0];
      if (tag === ' ') {
        oldLeft -= 1;
        newLeft -= 1;
      } else if (tag === '-') {
        oldLeft -= 1;
      } else if (tag === '+') {
        newLeft -= 1;
      } else if (tag === '\\') {
        // "\ No newline at end of file"
      } else if (line === '') {
        // Tolerate an empty context line some tools emit without the leading space.
        oldLeft -= 1;
        newLeft -= 1;
      } else {
        return false;
      }
      if (oldLeft < 0 || newLeft < 0) return false;
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      if (!sawPlusHeader) return false;
      oldLeft = hunk[1] === undefined ? 1 : Number.parseInt(hunk[1], 10);
      newLeft = hunk[2] === undefined ? 1 : Number.parseInt(hunk[2], 10);
      continue;
    }
    if (line.startsWith('diff --git ')) {
      const rest = line.slice('diff --git '.length);
      const plain = `a/${target} b/${target}`;
      if (rest !== plain) {
        const m = /^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/.exec(rest);
        if (
          !m ||
          unquoteGitPath(m[1] ?? '') !== `a/${target}` ||
          unquoteGitPath(m[2] ?? '') !== `b/${target}`
        ) {
          return false;
        }
      }
    } else if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const isPlus = line.startsWith('+++ ');
      const name = unquoteGitPath(line.slice(4).replace(/\t.*$/, ''));
      const expected = isPlus ? `b/${target}` : `a/${target}`;
      if (name !== expected && name !== '/dev/null') return false;
      if (isPlus) sawPlusHeader = true;
    } else if (/^(?:new file mode|deleted file mode|old mode|new mode) /.test(line)) {
      const mode = line.split(' ').pop() ?? '';
      if (!SAFE_PATCH_MODES.has(mode)) return false;
    } else if (
      /^(?:rename |copy |similarity index|dissimilarity index|Binary files|GIT binary patch)/.test(
        line,
      )
    ) {
      return false;
    } else if (/^[ +-]/.test(line)) {
      // Body line outside any hunk = hunk header counts disagree with the body.
      return false;
    }
  }
  return sawPlusHeader;
}

function sha256Hex(text: string): string {
  return new Bun.CryptoHasher('sha256').update(text).digest('hex');
}

/** Case-folds Windows/UNC paths (case-insensitive) while keeping POSIX paths case-sensitive. */
function indexLockKey(repoPath: string, distro: string | undefined): string {
  const normalized = repoPath.replaceAll('/', '\\').replace(/[\\]+$/, '');
  const windowsStyle = /^[A-Za-z]:\\/.test(normalized) || normalized.startsWith('\\\\');
  return `${windowsStyle ? normalized.toLowerCase() : normalized}\u0000${distro ?? ''}`;
}

function parseStatusOutput(raw: string): {
  branch: string | null;
  headOid: string | null;
  entries: GitStatusEntry[];
} {
  let branch: string | null = null;
  let headOid: string | null = null;
  const entries: GitStatusEntry[] = [];

  const records = raw.split('\0');
  let idx = 0;
  while (idx < records.length) {
    const rec = records[idx] ?? '';
    idx += 1;
    if (!rec) continue;
    if (rec.startsWith('# branch.head ')) {
      const val = rec.slice('# branch.head '.length).trim();
      branch = val === '(detached)' ? null : val;
    } else if (rec.startsWith('# branch.oid ')) {
      const val = rec.slice('# branch.oid '.length).trim();
      headOid = val === '(initial)' ? null : val;
    } else if (rec.startsWith('1 ')) {
      const fields = rec.split(' ');
      const xy = fields[1] ?? '..';
      const path = fields.slice(8).join(' ');
      if (path) {
        entries.push({
          path,
          indexStatus: xy[0] ?? '.',
          worktreeStatus: xy[1] ?? '.',
        });
      }
    } else if (rec.startsWith('2 ')) {
      const fields = rec.split(' ');
      const xy = fields[1] ?? '..';
      const path = fields.slice(9).join(' ');
      idx += 1; // Consume NUL-delimited original path for rename/copy.
      if (path) {
        entries.push({
          path,
          indexStatus: xy[0] ?? '.',
          worktreeStatus: xy[1] ?? '.',
        });
      }
    } else if (rec.startsWith('u ')) {
      const fields = rec.split(' ');
      const xy = fields[1] ?? 'UU';
      const path = fields.slice(10).join(' ');
      if (path) {
        entries.push({
          path,
          indexStatus: xy[0] ?? 'U',
          worktreeStatus: xy[1] ?? 'U',
        });
      }
    } else if (rec.startsWith('? ')) {
      const path = rec.slice(2);
      if (path) {
        entries.push({
          path,
          indexStatus: '?',
          worktreeStatus: '?',
        });
      }
    }
  }

  return { branch, headOid, entries };
}

interface WorktreeFields {
  path: string;
  headOid: string | null;
  branch: string | null;
}

function readWorktreeRecord(fields: WorktreeFields, record: string, literalPath: boolean): void {
  if (record.startsWith('worktree ')) {
    const value = record.slice('worktree '.length);
    // In `-z` output paths are unquoted and may legitimately contain newlines, spaces or
    // trailing whitespace, so they must be kept byte-for-byte.
    fields.path = literalPath ? value : value.trim();
  } else if (record.startsWith('HEAD ')) {
    fields.headOid = record.slice('HEAD '.length).trim();
  } else if (record.startsWith('branch ')) {
    const ref = record.slice('branch '.length).trim();
    fields.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
  }
}

function pushWorktree(out: GitWorktreeInfo[], fields: WorktreeFields): void {
  if (!fields.path) return;
  out.push({
    path: fields.path,
    branch: fields.branch,
    headOid: fields.headOid,
    isMain: out.length === 0,
  });
}

/**
 * Parses `git worktree list --porcelain`, in either its NUL-terminated (`-z`) form or the
 * legacy newline form. With `-z`, every attribute is its own NUL-terminated record and each
 * worktree block ends with an extra (empty) record, so paths containing newlines survive.
 */
function parseWorktreeList(raw: string): GitWorktreeInfo[] {
  const out: GitWorktreeInfo[] = [];
  if (raw.includes('\0')) {
    let fields: WorktreeFields = { path: '', headOid: null, branch: null };
    for (const record of raw.split('\0')) {
      if (!record) {
        pushWorktree(out, fields);
        fields = { path: '', headOid: null, branch: null };
        continue;
      }
      readWorktreeRecord(fields, record, true);
    }
    // Tolerate output missing the final block terminator.
    pushWorktree(out, fields);
    return out;
  }

  // Legacy newline format, kept for callers/tests that pass plain-text porcelain output.
  for (const block of raw.replace(/\r\n/g, '\n').trim().split('\n\n')) {
    if (!block.trim()) continue;
    const fields: WorktreeFields = { path: '', headOid: null, branch: null };
    for (const line of block.split('\n')) {
      readWorktreeRecord(fields, line, false);
    }
    pushWorktree(out, fields);
  }
  return out;
}

function parsePorcelainBlame(raw: string): GitBlameLine[] {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.trim()) return [];
  const rows = normalized.split('\n');
  const out: GitBlameLine[] = [];
  const authors = new Map<string, string>();
  const summaries = new Map<string, string>();

  let currentOid = '';
  let currentLine = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const line = rows[i] ?? '';
    if (!line) continue;
    if (line.startsWith('\t')) {
      if (currentOid && currentLine > 0) {
        out.push({
          lineNumber: currentLine,
          oid: currentOid,
          author: authors.get(currentOid) ?? 'unknown',
          summary: summaries.get(currentOid) ?? '',
          text: line.slice(1),
        });
      }
      continue;
    }
    const hdr = /^([0-9a-f]{40})\s+\d+\s+(\d+)/.exec(line);
    if (hdr) {
      currentOid = hdr[1] ?? '';
      currentLine = Number.parseInt(hdr[2] ?? '0', 10);
      continue;
    }
    if (line.startsWith('author ') && currentOid) {
      authors.set(currentOid, line.slice('author '.length).trim());
    } else if (line.startsWith('summary ') && currentOid) {
      summaries.set(currentOid, line.slice('summary '.length).trim());
    }
  }
  return out;
}

/** Parses `git diff --name-status -z` into a map from newPath to `GitDiffFile['status']`. */
function parseNameStatusMap(stdout: string): Map<string, GitDiffFile['status']> {
  const map = new Map<string, GitDiffFile['status']>();
  const tokens = stdout.split('\u0000');
  let i = 0;
  while (i < tokens.length) {
    const code = tokens[i];
    i += 1;
    if (!code) continue;
    const kind = code[0];
    if (kind === 'R' || kind === 'C') {
      const _oldPath = tokens[i] ?? '';
      const newPath = tokens[i + 1] ?? '';
      i += 2;
      if (newPath) map.set(newPath, kind === 'R' ? 'renamed' : 'added');
    } else {
      const path = tokens[i] ?? '';
      i += 1;
      if (!path) continue;
      if (kind === 'A') map.set(path, 'added');
      else if (kind === 'D') map.set(path, 'deleted');
      else map.set(path, 'modified');
    }
  }
  return map;
}

/** Parses `git diff --numstat -z` into lightweight `GitDiffFile` records with empty `hunks[]`. */
export function parseNumstatDiff(
  stdout: string,
  statusByPath?: ReadonlyMap<string, GitDiffFile['status']>,
): GitDiffFile[] {
  const files: GitDiffFile[] = [];
  const tokens = stdout.split('\u0000');
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    i += 1;
    if (!token) continue;
    const parts = token.split('\t');
    if (parts.length < 3) continue;
    const addedRaw = parts[0] ?? '0';
    const removedRaw = parts[1] ?? '0';
    const pathPart = parts.slice(2).join('\t');
    const isBinary = addedRaw === '-' || removedRaw === '-';
    const addedCount = isBinary ? 0 : Number.parseInt(addedRaw, 10) || 0;
    const removedCount = isBinary ? 0 : Number.parseInt(removedRaw, 10) || 0;
    let oldPath = pathPart;
    let newPath = pathPart;
    if (pathPart === '') {
      oldPath = tokens[i] ?? '';
      newPath = tokens[i + 1] ?? oldPath;
      i += 2;
    }
    if (!newPath) continue;
    const mappedStatus = statusByPath?.get(newPath);
    files.push({
      oldPath: oldPath || newPath,
      newPath,
      status: mappedStatus ?? (oldPath && oldPath !== newPath ? 'renamed' : 'modified'),
      isBinary,
      addedCount,
      removedCount,
      hunks: [],
    });
    if (files.length >= 512) break;
  }
  return files;
}

/**
 * @primitive GitService
 * @invariants Routes commands through `which-git.ts`: WSL paths use
 * `wsl.exe ... --exec git`; Windows paths use `git.exe`. `getLog` returns
 * topologically ordered history reachable from the worktree's HEAD and omits
 * empty `parents` and `refs` arrays. Index mutations (`applyHunk`, `commit`)
 * are serialized per repo (and distro) inside one GitService instance: the
 * check -> mutate -> recompute sequence holds an async lock, so a concurrent
 * caller cannot pass the same index version check. Cross-process races are
 * still possible and are not covered by this in-instance lock.
 * @consumers `WorkspaceService` (including `git.log` IPC).
 */
export class GitService {
  private readonly execGit: GitExecFn;
  /** Tail promise per repo/distro key; deleted once the chain goes idle. */
  private readonly indexLocks = new Map<string, Promise<void>>();

  constructor(options: { readonly execGit?: GitExecFn } = {}) {
    this.execGit = options.execGit ?? defaultGitExec;
  }

  /**
   * Serializes an index mutation with other mutations on the same repo/distro. Each waiter
   * chains onto the previous tail; the gate resolves in `finally`, so a failed mutation cannot
   * poison later callers, and the map entry is removed when no waiter has replaced the tail.
   */
  private async withIndexLock<T>(
    repoPath: string,
    distro: string | undefined,
    mutate: () => Promise<T>,
  ): Promise<T> {
    const key = indexLockKey(repoPath, distro);
    const previous = this.indexLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.indexLocks.set(key, tail);

    await previous;
    try {
      return await mutate();
    } finally {
      release();
      if (this.indexLocks.get(key) === tail) {
        this.indexLocks.delete(key);
      }
    }
  }

  private async runGit(
    repoPath: string,
    subArgs: readonly string[],
    options: {
      readonly distro?: string;
      readonly stdin?: string;
      readonly allowNonZero?: boolean;
      readonly timeoutMs?: number;
      readonly env?: Readonly<Record<string, string>>;
    } = {},
  ): Promise<GitExecResult> {
    let baseArgv: string[];
    try {
      const route = resolveGit(repoPath, options.distro);
      baseArgv = toProcessArgv(route);
    } catch {
      throw new GitServiceError('invalid_worktree');
    }
    const res = await this.execGit([...baseArgv, ...subArgs], {
      stdin: options.stdin,
      maxOutputBytes: DEFAULT_GIT_MAX_OUTPUT_BYTES,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.env ? { env: { ...options.env } } : {}),
    });
    if (res.exitCode !== 0 && !options.allowNonZero) {
      throw new GitServiceError('git_failed');
    }
    return res;
  }

  async computeIndexVersion(repoPath: string, distro?: string): Promise<string> {
    const [statusRes, cachedRes, headRes] = await Promise.all([
      this.runGit(repoPath, ['status', '--porcelain=v2', '--branch', '-z'], { distro }),
      this.runGit(repoPath, ['diff', '--cached', '--raw', '-z'], { distro, allowNonZero: true }),
      this.runGit(repoPath, ['rev-parse', '--verify', 'HEAD'], { distro, allowNonZero: true }),
    ]);
    const headMarker = headRes.exitCode === 0 ? headRes.stdout.trim() : 'UNBORN';
    return sha256Hex(`${headMarker}\u0000${statusRes.stdout}\u0000${cachedRes.stdout}`);
  }

  async getStatus(
    repoPath: string,
    distro?: string,
  ): Promise<{
    readonly repoPath: string;
    readonly envKind: 'windows' | 'wsl';
    readonly branch: string | null;
    readonly headOid: string | null;
    readonly indexVersion: string;
    readonly entries: GitStatusEntry[];
    readonly worktrees: GitWorktreeInfo[];
  }> {
    let envKind: 'windows' | 'wsl';
    try {
      envKind = resolveGit(repoPath, distro).env;
    } catch {
      throw new GitServiceError('invalid_worktree');
    }
    const [statusRes, worktreeRes, indexVersion] = await Promise.all([
      this.runGit(repoPath, ['status', '--porcelain=v2', '--branch', '-z'], { distro }),
      this.runGit(repoPath, ['worktree', 'list', '--porcelain', '-z'], {
        distro,
        allowNonZero: true,
      }),
      this.computeIndexVersion(repoPath, distro),
    ]);
    const parsed = parseStatusOutput(statusRes.stdout);
    const worktrees = worktreeRes.exitCode === 0 ? parseWorktreeList(worktreeRes.stdout) : [];
    return {
      repoPath,
      envKind,
      branch: parsed.branch,
      headOid: parsed.headOid,
      indexVersion,
      entries: parsed.entries,
      worktrees,
    };
  }

  async getDiff(input: {
    readonly repoPath: string;
    readonly staged: boolean;
    readonly filePath?: string;
    readonly oldFilePath?: string;
    readonly summaryOnly?: boolean;
    readonly distro?: string;
  }): Promise<{
    readonly repoPath: string;
    readonly staged: boolean;
    readonly indexVersion: string;
    readonly files: GitDiffFile[];
  }> {
    const pathspecs: string[] = [];
    if (input.oldFilePath && input.oldFilePath !== input.filePath) {
      pathspecs.push(`:(literal)${input.oldFilePath}`);
    }
    if (input.filePath) {
      pathspecs.push(`:(literal)${input.filePath}`);
    }
    const args = input.summaryOnly ? ['diff', '--numstat', '-z'] : ['diff', '--no-color'];
    if (input.staged) {
      args.push('--cached');
    }
    if (pathspecs.length > 0) {
      args.push('--', ...pathspecs);
    }
    if (input.summaryOnly) {
      const statusArgs = ['diff', '--name-status', '-z'];
      if (input.staged) statusArgs.push('--cached');
      if (pathspecs.length > 0) statusArgs.push('--', ...pathspecs);
      const [diffRes, statusRes, indexVersion] = await Promise.all([
        this.runGit(input.repoPath, args, { distro: input.distro }),
        this.runGit(input.repoPath, statusArgs, { distro: input.distro }),
        this.computeIndexVersion(input.repoPath, input.distro),
      ]);
      return {
        repoPath: input.repoPath,
        staged: input.staged,
        indexVersion,
        files: parseNumstatDiff(diffRes.stdout, parseNameStatusMap(statusRes.stdout)),
      };
    }
    const [diffRes, indexVersion] = await Promise.all([
      this.runGit(input.repoPath, args, { distro: input.distro }),
      this.computeIndexVersion(input.repoPath, input.distro),
    ]);
    return {
      repoPath: input.repoPath,
      staged: input.staged,
      indexVersion,
      files: parseUnifiedDiff(diffRes.stdout),
    };
  }

  async applyHunk(input: {
    readonly repoPath: string;
    readonly mode:
      | 'stage_hunk'
      | 'unstage_hunk'
      | 'stage_file'
      | 'unstage_file'
      | 'revert_hunk'
      | 'revert_file'
      | 'stage_all'
      | 'unstage_all';
    readonly filePath?: string;
    readonly hunkPatch?: string;
    readonly expectedIndexVersion: string;
    readonly distro?: string;
  }): Promise<{
    readonly applied: boolean;
    readonly stale: boolean;
    readonly indexVersion: string;
    readonly oid: string | null;
  }> {
    return this.withIndexLock(input.repoPath, input.distro, async () => {
      const currentVersion = await this.computeIndexVersion(input.repoPath, input.distro);
      if (currentVersion !== input.expectedIndexVersion) {
        return { applied: false, stale: true, indexVersion: currentVersion, oid: null };
      }

      const mut = { distro: input.distro, timeoutMs: MUTATING_GIT_TIMEOUT_MS };
      const hunkArgs: Partial<Record<typeof input.mode, readonly string[]>> = {
        stage_hunk: ['apply', '--cached', '--unidiff-zero', '-'],
        unstage_hunk: ['apply', '--cached', '--reverse', '--unidiff-zero', '-'],
        revert_hunk: ['apply', '--reverse', '--unidiff-zero', '-'],
      };
      const applyArgs = hunkArgs[input.mode];
      if (applyArgs) {
        // The patch must not reach beyond the file the caller named (and was approved for).
        if (
          !input.filePath ||
          !input.hunkPatch ||
          !patchTouchesOnly(input.hunkPatch, input.filePath)
        ) {
          throw new GitServiceError('git_failed');
        }
        await this.runGit(input.repoPath, applyArgs, { ...mut, stdin: input.hunkPatch });
      } else if (input.mode === 'stage_all') {
        await this.runGit(input.repoPath, ['add', '-A'], mut);
      } else if (input.mode === 'unstage_all') {
        const headCheck = await this.runGit(input.repoPath, ['rev-parse', '--verify', 'HEAD'], {
          ...mut,
          allowNonZero: true,
        });
        if (headCheck.exitCode === 0) {
          await this.runGit(input.repoPath, ['reset', 'HEAD'], mut);
        } else {
          // Unborn HEAD: remove only index entries (with `-f` so `AM` files keep working-tree edits).
          await this.runGit(
            input.repoPath,
            ['rm', '-r', '-f', '--cached', '--ignore-unmatch', '.'],
            mut,
          );
        }
      } else if (input.mode === 'revert_file') {
        if (!input.filePath) throw new GitServiceError('git_failed');
        await this.runGit(input.repoPath, ['checkout', '--', `:(literal)${input.filePath}`], mut);
      } else if (input.mode === 'stage_file') {
        if (!input.filePath) throw new GitServiceError('git_failed');
        await this.runGit(input.repoPath, ['add', '--', `:(literal)${input.filePath}`], mut);
      } else {
        if (!input.filePath) throw new GitServiceError('git_failed');
        const headCheck = await this.runGit(input.repoPath, ['rev-parse', '--verify', 'HEAD'], {
          ...mut,
          allowNonZero: true,
        });
        if (headCheck.exitCode === 0) {
          await this.runGit(
            input.repoPath,
            ['reset', 'HEAD', '--', `:(literal)${input.filePath}`],
            mut,
          );
        } else {
          await this.runGit(
            input.repoPath,
            ['rm', '-f', '--cached', '--', `:(literal)${input.filePath}`],
            mut,
          );
        }
      }

      const nextVersion = await this.computeIndexVersion(input.repoPath, input.distro);
      return { applied: true, stale: false, indexVersion: nextVersion, oid: null };
    });
  }

  async listBranches(
    repoPath: string,
    distro?: string,
  ): Promise<{ readonly current: string | null; readonly branches: string[] }> {
    const res = await this.runGit(
      repoPath,
      ['branch', '--sort=-committerdate', '--format=%(HEAD)\t%(refname:short)'],
      { distro, allowNonZero: true },
    );
    if (res.exitCode !== 0) return { current: null, branches: [] };
    let current: string | null = null;
    const branches: string[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line) continue;
      const [head, name] = line.split('\t');
      const trimmed = name?.trim();
      if (!trimmed) continue;
      if (head === '*') current = trimmed;
      branches.push(trimmed);
      if (branches.length >= 512) break;
    }
    return { current, branches };
  }

  async branchAction(input: {
    readonly repoPath: string;
    readonly action: 'checkout' | 'create';
    readonly branch: string;
    readonly distro?: string;
  }): Promise<{
    readonly applied: boolean;
    readonly stale: boolean;
    readonly indexVersion: string;
    readonly oid: string | null;
  }> {
    return this.withIndexLock(input.repoPath, input.distro, async () => {
      const args =
        input.action === 'create' ? ['switch', '-c', input.branch] : ['switch', input.branch];
      await this.runGit(input.repoPath, args, {
        distro: input.distro,
        timeoutMs: MUTATING_GIT_TIMEOUT_MS,
      });
      const [headRes, nextVersion] = await Promise.all([
        this.runGit(input.repoPath, ['rev-parse', 'HEAD'], {
          distro: input.distro,
          allowNonZero: true,
        }),
        this.computeIndexVersion(input.repoPath, input.distro),
      ]);
      return {
        applied: true,
        stale: false,
        indexVersion: nextVersion,
        oid: headRes.exitCode === 0 ? headRes.stdout.trim() : null,
      };
    });
  }

  async sync(input: {
    readonly repoPath: string;
    readonly action:
      | 'pull'
      | 'pull_origin'
      | 'push'
      | 'fetch'
      | 'fetch_origin'
      | 'stash_push'
      | 'stash_pop';
    readonly branch?: string;
    readonly distro?: string;
  }): Promise<{
    readonly applied: boolean;
    readonly stale: boolean;
    readonly indexVersion: string;
    readonly oid: string | null;
  }> {
    return this.withIndexLock(input.repoPath, input.distro, async () => {
      let prevStashOid: string | null = null;
      if (input.action === 'stash_push') {
        const prevStash = await this.runGit(
          input.repoPath,
          ['rev-parse', '-q', '--verify', 'refs/stash'],
          { distro: input.distro, allowNonZero: true },
        );
        prevStashOid = prevStash.exitCode === 0 ? prevStash.stdout.trim() : null;
      }
      let args: string[];
      switch (input.action) {
        case 'pull':
          args = input.branch ? ['pull', 'origin', input.branch] : ['pull'];
          break;
        case 'pull_origin':
          args = ['pull', 'origin'];
          break;
        case 'push':
          args = input.branch
            ? ['push', 'origin', `refs/heads/${input.branch}:refs/heads/${input.branch}`]
            : ['push'];
          break;
        case 'fetch':
          args = input.branch ? ['fetch', 'origin', input.branch] : ['fetch', 'origin'];
          break;
        case 'fetch_origin':
          args = ['fetch', 'origin'];
          break;
        case 'stash_push':
          args = ['stash', 'push', '-u'];
          break;
        case 'stash_pop':
          args = ['stash', 'pop'];
          break;
      }
      await this.runGit(input.repoPath, args, {
        distro: input.distro,
        timeoutMs: MUTATING_GIT_TIMEOUT_MS,
      });
      let applied = true;
      if (input.action === 'stash_push') {
        const nextStash = await this.runGit(
          input.repoPath,
          ['rev-parse', '-q', '--verify', 'refs/stash'],
          { distro: input.distro, allowNonZero: true },
        );
        const nextStashOid = nextStash.exitCode === 0 ? nextStash.stdout.trim() : null;
        applied = Boolean(nextStashOid && nextStashOid !== prevStashOid);
      }
      const [headRes, nextVersion] = await Promise.all([
        this.runGit(input.repoPath, ['rev-parse', 'HEAD'], {
          distro: input.distro,
          allowNonZero: true,
        }),
        this.computeIndexVersion(input.repoPath, input.distro),
      ]);
      return {
        applied,
        stale: false,
        indexVersion: nextVersion,
        oid: headRes.exitCode === 0 ? headRes.stdout.trim() : null,
      };
    });
  }

  async commit(input: {
    readonly repoPath: string;
    readonly message: string;
    readonly expectedIndexVersion: string;
    readonly distro?: string;
  }): Promise<{
    readonly applied: boolean;
    readonly stale: boolean;
    readonly indexVersion: string;
    readonly oid: string | null;
  }> {
    return this.withIndexLock(input.repoPath, input.distro, async () => {
      const currentVersion = await this.computeIndexVersion(input.repoPath, input.distro);
      if (currentVersion !== input.expectedIndexVersion) {
        return { applied: false, stale: true, indexVersion: currentVersion, oid: null };
      }
      // Commit runs user hooks (lint, tests): the default 10s budget would kill it mid-way.
      await this.runGit(input.repoPath, ['commit', '-m', input.message], {
        distro: input.distro,
        timeoutMs: MUTATING_GIT_TIMEOUT_MS,
      });
      const [headRes, nextVersion] = await Promise.all([
        this.runGit(input.repoPath, ['rev-parse', 'HEAD'], { distro: input.distro }),
        this.computeIndexVersion(input.repoPath, input.distro),
      ]);
      return {
        applied: true,
        stale: false,
        indexVersion: nextVersion,
        oid: headRes.stdout.trim(),
      };
    });
  }

  async getLog(input: {
    readonly repoPath: string;
    readonly limit?: number;
    readonly filePath?: string;
    readonly distro?: string;
  }): Promise<GitCommitEntry[]> {
    const limit = Math.min(200, Math.max(1, input.limit ?? 50));
    const args = [
      'log',
      '--topo-order',
      'HEAD',
      '-n',
      String(limit),
      '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%P%x1f%D%x1e',
      '--',
    ];
    if (input.filePath) {
      args.push(input.filePath);
    }
    const res = await this.runGit(input.repoPath, args, {
      distro: input.distro,
      allowNonZero: true,
    });
    if (res.exitCode !== 0 || !res.stdout.trim()) {
      return [];
    }
    const commits: GitCommitEntry[] = [];
    for (const rawRecord of res.stdout.split('\u001e')) {
      const record = rawRecord.trim();
      if (!record) continue;
      const [
        oid = '',
        shortOid = '',
        author = '',
        dateIso = '',
        subject = '',
        rawParents = '',
        rawRefs = '',
      ] = record.split('\u001f');
      if (oid.length >= 4) {
        const parents = rawParents
          .trim()
          .split(/\s+/)
          .filter((p) => p.length >= 4)
          .slice(0, 16);
        const refs = rawRefs
          .split(',')
          .map((r) =>
            r
              .trim()
              .replace(/^HEAD\s*->\s*/, '')
              .replace(/^tag:\s*/, ''),
          )
          .filter((r) => r.length > 0 && r !== 'HEAD' && !r.endsWith('/HEAD'))
          .slice(0, 16);
        commits.push({
          oid,
          shortOid: shortOid || oid.slice(0, 7),
          author: author.slice(0, 128),
          dateIso: dateIso.slice(0, 64),
          subject: subject.slice(0, 512),
          ...(parents.length > 0 ? { parents } : {}),
          ...(refs.length > 0 ? { refs } : {}),
        });
      }
    }
    return commits;
  }

  async getBlame(input: {
    readonly repoPath: string;
    readonly filePath: string;
    readonly distro?: string;
  }): Promise<GitBlameLine[]> {
    const res = await this.runGit(
      input.repoPath,
      ['blame', '--line-porcelain', '--', input.filePath],
      {
        distro: input.distro,
      },
    );
    return parsePorcelainBlame(res.stdout);
  }

  /**
   * @primitive GitService.getAheadBehind
   * @invariants Computes ahead/behind commit counts strictly from local refs
   * (`HEAD...@{upstream}`), never performing network I/O; returns
   * `{ ahead: 0, behind: 0, upstream: null }` when the branch has no configured upstream.
   * @consumers `WorkspaceService` (`git.status` handler), `GitBackgroundRefresher`
   */
  async getAheadBehind(repoPath: string, distro?: string): Promise<GitAheadBehind> {
    const upRes = await this.runGit(
      repoPath,
      ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'],
      { distro, allowNonZero: true },
    );
    const upstream = upRes.exitCode === 0 ? upRes.stdout.trim() : '';
    if (!upstream) {
      return { ahead: 0, behind: 0, upstream: null };
    }
    const countsRes = await this.runGit(
      repoPath,
      ['rev-list', '--left-right', '--count', `HEAD...${upstream}`],
      { distro, allowNonZero: true },
    );
    if (countsRes.exitCode !== 0) {
      return { ahead: 0, behind: 0, upstream };
    }
    const parts = countsRes.stdout.trim().split(/\s+/);
    const ahead = Number.parseInt(parts[0] ?? '0', 10) || 0;
    const behind = Number.parseInt(parts[1] ?? '0', 10) || 0;
    return { ahead, behind, upstream };
  }

  /**
   * @primitive GitService.backgroundFetch
   * @invariants
   * - Never touches `.git/FETCH_HEAD`: relies on `--no-write-fetch-head` (git >= 2.29) rather than a
   *   snapshot/restore, which would race and clobber a concurrent user-initiated fetch.
   * - Never prompts: `credential.interactive=never` keeps credential managers from opening login UI.
   * - Never throws for remote failures; resolves `false` so background callers stay quiet.
   * @consumers `GitBackgroundRefresher` (via `WorkspaceService` `git.status`)
   */
  async backgroundFetch(
    repoPath: string,
    options: { readonly distro?: string; readonly remote?: string } = {},
  ): Promise<boolean> {
    const args = [
      '-c',
      'credential.interactive=never',
      'fetch',
      '--no-write-fetch-head',
      '--no-tags',
      '--quiet',
    ];
    if (options.remote) args.push('--', options.remote);
    try {
      const res = await this.runGit(repoPath, args, {
        distro: options.distro,
        allowNonZero: true,
        timeoutMs: BACKGROUND_FETCH_TIMEOUT_MS,
        env: {
          GIT_TERMINAL_PROMPT: '0',
          GCM_INTERACTIVE: 'never',
          ...(process.env.GIT_SSH_COMMAND ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }),
        },
      });
      return res.exitCode === 0;
    } catch {
      return false;
    }
  }
}
