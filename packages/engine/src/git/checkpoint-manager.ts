import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
  win32,
} from 'node:path';
import { CHECKPOINT_REF_PREFIX, type CheckpointKind, gitRelativePathSchema } from '@usagii/shared';
import { extractFileOutline, type SymbolRange } from '../context/ast-ledger';
import type {
  AsyncCheckpointStore,
  CheckpointBlobInput,
  CheckpointBlobRecord,
  CheckpointRecord,
  CheckpointRefIntent,
  OpenRewindAttempt,
  RewindProgressRecord,
} from '../db/checkpoint-store';
import { buildDistroArgv } from '../wsl/cli';
import { classifyPath, toWslUnc } from '../wsl/paths';
import { applyLineEnding, detectLineEnding } from './line-endings';
import { defaultGitExec, type GitExecFn, MUTATING_GIT_TIMEOUT_MS } from './service';
import { type GitRoute, resolveGit } from './which-git';
import { canonicalWorktreeKey } from './worktree-key';
import { isValidBranchName } from './worktree-manager';

/** Above this many untracked, non-ignored files the capture keeps what fits and stops deleting new files on rewind. */
export const CHECKPOINT_UNTRACKED_MAX_FILES = 5_000;
/** Above this many untracked bytes (total) the capture is likewise marked incomplete. */
export const CHECKPOINT_UNTRACKED_MAX_BYTES = 50 * 1024 * 1024;
/** First-touch blobs larger than this are not stored (the rewind reports them as skipped). */
export const CHECKPOINT_TOUCHED_MAX_BYTES = 16 * 1024 * 1024;
/**
 * Largest capture-time ignored-and-present listing a Git checkpoint records; beyond it the
 * untracked capture counts as incomplete (rewind then never deletes uncaptured untracked paths).
 */
export const CHECKPOINT_IGNORED_MAX_ENTRIES = 20_000;
/** Resolved checkpoints kept in memory so repeated mutations in one turn cost no worker round trip. */
const RESOLVED_CACHE_MAX = 256;

/** Event payloads `CheckpointManager` reports; `DurableChatService` journals them in the `EventStore`. */
export type CheckpointManagerEvent =
  | {
      readonly kind: 'checkpoint_created';
      readonly threadId: string;
      readonly turnId: string;
      readonly checkpointKind: CheckpointKind;
      readonly blobCount: number;
    }
  | {
      readonly kind: 'checkpoint_rewound';
      readonly threadId: string;
      readonly turnId: string;
      readonly mode: 'turn' | 'symbol';
      readonly rewoundTurnIds: readonly string[];
      readonly restoredCount: number;
      readonly removedCount: number;
      readonly filePath?: string;
      readonly symbolName?: string;
    };

export interface CheckpointRewindResult {
  readonly rewound: boolean;
  /** Paths relative to the checkpoint root (repo top-level for Git), `/`-separated. */
  readonly restoredFiles: readonly string[];
  readonly removedFiles: readonly string[];
  readonly skippedFiles: readonly string[];
  /** Engine-local reasons keyed by path, plus `_` for a whole-rewind refusal. Never on the wire. */
  readonly skippedReasons: Readonly<Record<string, string>>;
  /**
   * Set only on a whole-rewind refusal before any write (same value as `skippedReasons._`). Check
   * this, never the `_` key: a checkpointed file literally named `_` is reported under that key too.
   */
  readonly refusal?: string;
  /** The target turn and every later, not-yet-rewound checkpointed turn, oldest first. */
  readonly rewoundTurnIds: readonly string[];
  /** On success: the checkpoint ids (oldest first) covered by the rewind; pass to `completeRewind`. */
  readonly downstreamCheckpointIds?: readonly string[];
  /**
   * `true` when `deferCompletion` was requested and the restore succeeded: checkpoints are not yet
   * marked rewound and no event was emitted until `completeRewind` runs.
   */
  readonly completionPending?: boolean;
}

export type SymbolRewindFailure =
  | 'no_checkpoint'
  | 'invalid_path'
  | 'file_missing'
  | 'file_changed'
  | 'unsupported_span'
  | 'symbol_not_in_checkpoint'
  | 'symbol_not_found'
  | 'symbol_ambiguous'
  /** `DurableChatService` only: the caller's worktree is not the checkpoint's root (or under it). */
  | 'worktree_mismatch';

export type SymbolRewindResult =
  | {
      readonly reverted: true;
      readonly filePath: string;
      readonly symbolName: string;
      /** 1-based line range of the restored node in the rewritten file. */
      readonly startLine: number;
      readonly endLine: number;
      readonly unchanged: boolean;
    }
  | { readonly reverted: false; readonly reason: SymbolRewindFailure };

export interface CheckpointManagerOptions {
  readonly store: AsyncCheckpointStore;
  readonly execGit?: GitExecFn;
  /** Git argv route for a root; defaults to `resolveGit` (Windows `git.exe` or `wsl.exe -d`). */
  readonly resolveRoute?: (root: string, distro?: string) => GitRoute;
  readonly onEvent?: (event: CheckpointManagerEvent) => void | Promise<void>;
  readonly log?: (message: string) => void;
  readonly maxUntrackedFiles?: number;
  readonly maxUntrackedBytes?: number;
}

interface GitContext {
  readonly route: GitRoute;
  /** Same route with `-C <toplevel>`. */
  readonly topRoute: GitRoute;
  /** Toplevel as git sees it (Linux path for WSL). */
  readonly gitTop: string;
  /** Toplevel as this process's fs sees it (UNC for WSL). */
  readonly fsTop: string;
  /** Absolute git dir as git sees it. */
  readonly gitDir: string;
}

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const READ_ENV = { GIT_OPTIONAL_LOCKS: '0' } as const;
/** `READ_ENV` plus the C locale, so Git's "not a git repository" message is never translated. */
const PROBE_ENV = { ...READ_ENV, LC_ALL: 'C', LANGUAGE: 'C' } as const;

function firstOid(stdout: string): string | null {
  const line = stdout.trim().split(/\r?\n/)[0]?.trim() ?? '';
  return OID.test(line) ? line : null;
}

function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
}

/** UTF-8 text of `absPath` when it is a readable regular file; `null` otherwise (never throws). */
function readRegularFileUtf8(absPath: string): string | null {
  try {
    if (!statSync(absPath).isFile()) return null;
    return readFileSync(absPath, 'utf8');
  } catch {
    return null;
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** Ref-safe segment: ids are normally UUIDs; anything else is reduced and hash-suffixed. */
function refSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 96);
  if (cleaned === raw && cleaned.length > 0) return cleaned;
  return `${cleaned || 'id'}-${sha256Hex(new TextEncoder().encode(raw)).slice(0, 10)}`;
}

/** `refs/usagii-checkpoints/<threadId>/<turnId>`; never a branch, tag or stash entry. */
/**
 * Stable ref pinning a turn's shadow commit: `refs/usagii-checkpoints/<threadId>/<turnId>`.
 * Lives in Git's ref namespace so GC keeps the snapshot reachable; to push all refs while keeping
 * uncommitted snapshots local, use an explicit refspec with negative exclusion (Git 2.53+):
 * `git push origin 'refs/*:refs/*' '^refs/usagii-checkpoints/*'` (never combine with `--mirror`).
 */
export function checkpointRefName(threadId: string, turnId: string): string {
  return `${CHECKPOINT_REF_PREFIX}/${refSegment(threadId)}/${refSegment(turnId)}`;
}

/**
 * Host-relative path → `/`-separated. Only the host separator is translated: on POSIX a literal
 * `\` is a filename character and is preserved (Windows' `sep` is `\` already).
 */
function toPosixRel(p: string): string {
  return p.split(sep).join('/');
}

const READ_ONLY_COMMANDS = new Set([
  'ls',
  'dir',
  'cat',
  'type',
  'head',
  'tail',
  'less',
  'more',
  'wc',
  'pwd',
  'echo',
  'printf',
  'rg',
  'grep',
  'egrep',
  'fgrep',
  'which',
  'where',
  'whoami',
  'printenv',
  'date',
  'stat',
  'file',
  'tree',
  'du',
  'df',
  'uname',
  'get-childitem',
  'get-content',
  'get-location',
  'select-string',
  'test-path',
]);

const READ_ONLY_GIT = new Set([
  'status',
  'diff',
  'log',
  'show',
  'blame',
  'rev-parse',
  'ls-files',
  'ls-tree',
  'cat-file',
  'grep',
  'describe',
  'shortlog',
  'reflog',
]);

const READ_ONLY_GIT_GLOBAL_FLAGS = new Set([
  '--no-pager',
  '--no-optional-locks',
  '--literal-pathspecs',
  '--glob-pathspecs',
  '--noglob-pathspecs',
  '--icase-pathspecs',
  '--paginate',
  '-p',
  '-P',
]);

const READ_ONLY_GIT_GLOBAL_WITH_VALUE = new Set(['-C', '--git-dir', '--work-tree']);

const READ_ONLY_GIT_SUB_FLAGS = new Set([
  '-s',
  '-u',
  '-b',
  '-z',
  '-v',
  '-q',
  '-n',
  '-p',
  '-w',
  '-M',
  '-C',
  '-L',
  '-S',
  '-G',
  '-E',
  '-F',
  '-i',
  '-I',
  '-l',
  '-c',
  '-h',
  '-r',
  '-t',
  '-d',
  '-m',
  '-a',
  '-U',
  '--porcelain',
  '--short',
  '--branch',
  '--untracked-files',
  '--ignored',
  '--no-renames',
  '--cached',
  '--staged',
  '--stat',
  '--numstat',
  '--shortstat',
  '--summary',
  '--name-only',
  '--name-status',
  '--raw',
  '--patch',
  '--no-patch',
  '--oneline',
  '--graph',
  '--decorate',
  '--all',
  '--abbrev-commit',
  '--no-abbrev-commit',
  '--first-parent',
  '--merges',
  '--no-merges',
  '--reverse',
  '--follow',
  '--color',
  '--no-color',
  '--word-diff',
  '--ignore-space-change',
  '--ignore-all-space',
  '--ignore-blank-lines',
  '--no-ext-diff',
  '--no-textconv',
  '--quiet',
  '--exit-code',
  '--check',
  '--verify',
  '--show-toplevel',
  '--git-dir',
  '--absolute-git-dir',
  '--abbrev-ref',
  '--is-inside-work-tree',
  '--symbolic-full-name',
  '--others',
  '--exclude-standard',
  '--modified',
  '--deleted',
  '--stage',
  '--full-tree',
  '--full-name',
  '--tags',
  '--always',
  '--dirty',
  '--long',
  '--exact-match',
  '--line-number',
  '--count',
  '--files-with-matches',
  '--fixed-strings',
  '--extended-regexp',
  '--perl-regexp',
  '--ignore-case',
  '--no-index',
  '--version',
]);

const READ_ONLY_GIT_VALUE_FLAG_PREFIXES = [
  '--porcelain=',
  '--untracked-files=',
  '--ignored=',
  '--format=',
  '--pretty=',
  '--max-count=',
  '--since=',
  '--until=',
  '--author=',
  '--grep=',
  '--color=',
  '--word-diff=',
  '--unified=',
  '--abbrev=',
  '--diff-filter=',
];

function isReadOnlyGitTokens(tokens: readonly string[]): boolean {
  let i = 1;
  while (i < tokens.length) {
    const tok = tokens[i] as string;
    if (tok === '--version' || tok === '--help' || tok === '-v' || tok === '-h') {
      return true;
    }
    if (!tok.startsWith('-')) break;
    if (READ_ONLY_GIT_GLOBAL_FLAGS.has(tok)) {
      i += 1;
      continue;
    }
    if (READ_ONLY_GIT_GLOBAL_WITH_VALUE.has(tok)) {
      if (i + 1 >= tokens.length) return false;
      i += 2;
      continue;
    }
    if (tok.startsWith('--git-dir=') || tok.startsWith('--work-tree=')) {
      i += 1;
      continue;
    }
    return false;
  }
  const sub = tokens[i]?.toLowerCase();
  if (!sub || !READ_ONLY_GIT.has(sub)) return false;
  let afterDoubleDash = false;
  for (let j = i + 1; j < tokens.length; j += 1) {
    const tok = tokens[j] as string;
    if (afterDoubleDash) continue;
    if (tok === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (sub === 'reflog' && !tok.startsWith('-')) {
      const lower = tok.toLowerCase();
      if (lower === 'expire' || lower === 'delete') return false;
      continue;
    }
    if (!tok.startsWith('-')) continue;
    if (READ_ONLY_GIT_SUB_FLAGS.has(tok)) continue;
    if (/^-(?:n|U)\d+$/.test(tok) || /^-\d+$/.test(tok)) continue;
    if (READ_ONLY_GIT_VALUE_FLAG_PREFIXES.some((p) => tok.startsWith(p))) continue;
    return false;
  }
  return true;
}

/**
 * Conservative classifier for a terminal command line: `false` only for commands known not to
 * write files (listing, reading, searching, read-only `git` subcommands with allowlisted options,
 * `find` without `-delete` / `-exec`), with no output redirection, `tee`, or command chaining.
 * Everything else (builds, installs, scripts, unrecognized options, unknown binaries) counts as
 * mutating, so it fails closed.
 */
export function isMutatingCommand(commandLine: string): boolean {
  const line = commandLine.trim();
  if (!line) return false;
  if (/[;&`]|\$\(|\|\||>|<\(/.test(line)) return true;
  for (const stage of line.split('|')) {
    const tokens = stage.trim().split(/\s+/).filter(Boolean);
    if (isMutatingStage(tokens)) return true;
  }
  return false;
}

/** `env` options without a value; anything else unrecognized fails closed (mutating). */
const ENV_FLAGS = new Set(['-i', '--ignore-environment', '-0', '--null', '-v', '--debug', '-']);
/** `env` options followed by a separate value token. */
const ENV_FLAGS_WITH_VALUE = new Set(['-u', '--unset', '-C', '--chdir']);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

function isMutatingStage(tokens: readonly string[], depth = 0): boolean {
  const bin = (tokens[0] ?? '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.exe$/i, '')
    .toLowerCase();
  if (!bin) return true;
  if (bin === 'tee' || bin === 'sed' || bin === 'xargs') return true;
  if (bin === 'git') return !isReadOnlyGitTokens(tokens);
  if (bin === 'find') {
    return tokens.some((t) => /^-(delete|exec|execdir|ok|okdir|fprint)/.test(t));
  }
  if (bin === 'env') {
    // `env [OPTION]... [NAME=VALUE]... [COMMAND [ARG]...]`: classify the program it runs.
    if (depth > 4) return true;
    let i = 1;
    let endOfOptions = false;
    while (i < tokens.length) {
      const tok = tokens[i] as string;
      if (!endOfOptions && tok === '--') {
        endOfOptions = true;
        i += 1;
        continue;
      }
      if (!endOfOptions && tok.startsWith('-')) {
        if (tok === '--help' || tok === '--version') return false;
        if (ENV_FLAGS.has(tok)) {
          i += 1;
          continue;
        }
        if (ENV_FLAGS_WITH_VALUE.has(tok)) {
          if (i + 1 >= tokens.length) return true;
          i += 2;
          continue;
        }
        if (/^--(?:unset|chdir)=./.test(tok) || /^-[uC]./.test(tok)) {
          i += 1;
          continue;
        }
        // `-S` / `--split-string`, signal options, bundled flags, …: cannot tell what runs.
        return true;
      }
      if (ENV_ASSIGNMENT.test(tok)) {
        i += 1;
        continue;
      }
      break;
    }
    // Bare `env` (options/assignments only) just prints the environment.
    if (i >= tokens.length) return false;
    return isMutatingStage(tokens.slice(i), depth + 1);
  }
  return !READ_ONLY_COMMANDS.has(bin);
}

/**
 * @primitive CheckpointManager
 * @invariants
 * - At most one shadow checkpoint per `(threadId, turnId)`, taken lazily by `ensureCheckpoint`
 *   at the first file-mutating tool of a turn (brokered `fs/write_text_file`, a mutating
 *   `terminal/create`, or a native harness edit/execute permission request). Read-only turns
 *   never reach it, so they cost nothing.
 * - Git roots: `git stash create` (index + tracked edits, never added to `git stash list`), else
 *   `HEAD`, pinned with `update-ref refs/usagii-checkpoints/<threadId>/<turnId>` so it survives
 *   `gc`; no commit is made on any branch and the user's index, HEAD, stash and branches are never
 *   written. Untracked, non-ignored files are captured as blobs (`source = 'untracked'`) within
 *   `CHECKPOINT_UNTRACKED_MAX_FILES` / `_BYTES`; past a cap the capture is marked incomplete and a
 *   rewind then never deletes untracked files. A complete capture also records the paths that exist
 *   but are ignored (v33 listing, ignored dirs collapsed, `CHECKPOINT_IGNORED_MAX_ENTRIES`); without
 *   that listing it counts as incomplete. Capture-time presence is decided from this evidence
 *   (shadow tree, untracked blobs, ignored listing), never from current ignore rules alone.
 * - Non-Git roots (or an unborn `HEAD`): `kind = 'blobs'`, first-touch pre-edit file blobs only
 *   (`capturePreEdit`); terminal side effects there cannot be undone.
 * - `rewindToTurn` restores through a temporary `GIT_INDEX_FILE` (`read-tree HEAD` → `add -A|-u`
 *   → drop capture-time untracked paths → drop removals the capture cannot prove absent →
 *   `read-tree <checkpoint>` into the temporary index → remove only planned removals →
 *   `checkout-index --force` only planned restores), so only planned paths are rewritten, the real
 *   index is untouched, unrelated external edits during `beforeCheckout` survive, and a file that
 *   existed ignored at capture is never deleted; then capture-time
 *   untracked blobs and first-touch blobs are restored — with a complete untracked capture, a path
 *   absent from the target tree is replayed only when the target's own first-touch blob holds it or
 *   it is ignored (`git check-ignore --no-index`, judged after the tree restore, i.e. by the
 *   target's ignore files; fail closed), since a non-ignored path missing from both the tree and the
 *   untracked set was known absent; a first-touch blob (the target's or a later turn's) of a path
 *   the target's capture proves absent is applied as a removal (the file was created after the
 *   target was captured), also when the path is ignored; symbol rewind refuses such a blob as
 *   pre-turn source. A rejected untracked or ignored listing after the ref is pinned only marks the
 *   capture incomplete. Every path is re-contained under the root
 *   (`resolveExactContainedPath`: POSIX roots split on `/` only, missing components taken with the
 *   host `basename`; a `\` in a Git path under a Windows/WSL-UNC root is `unrepresentable_path`).
 * - Partial rewinds persist progress write-ahead (v31/v32 `CheckpointStore` rewind attempt rows):
 *   the tree step and each path are recorded pending before the filesystem is touched and done
 *   after, so a retry — even after a restart — never replays a completed step, and never replays
 *   a pending one whose outcome is unknown: it counts as done only when already in its target
 *   state. The attempt records its target turn (`targetTurnId`). A stuck attempt (a pending step
 *   not in its target state, another target meeting it, or a same-worktree checkpoint not in the
 *   first attempt's downstream set) is reset — progress cleared, no file written,
 *   `skippedReasons._ = 'rewind_attempt_reset'` with the possibly partly restored paths in
 *   `skippedFiles` (`'rewind_attempt_reset_failed'` and nothing changed if clearing fails) — and
 *   the next request runs a fresh attempt. The
 *   target and all later checkpoints are marked rewound (`checkpoint_rewound` event) only once
 *   every path succeeded; with `deferCompletion` the caller marks them via `completeRewind`, which
 *   throws (progress kept) when the durable mark fails. An already-rewound checkpoint is refused.
 * - `discardIfUnreleased` deletes a checkpoint (row, blobs, ref) this process created only while
 *   no mutation was released against it (`capturePreEdit*` without `release: false`,
 *   `ensureCheckpoint({ release: true })` or `markReleased`) and no capture is in flight; anything
 *   else keeps it.
 * - The tree restore never deletes the legacy `TurnCheckpointStore` directories
 *   (`**\/.usagii/checkpoints/**`, `**\/.uraura/checkpoints/**` are excluded from the temporary
 *   index), so a mixed rewind can still read legacy snapshots afterwards.
 * - Same-worktree checks (downstream set) compare `canonicalWorktreeKey`s; `coversPath` tells a
 *   caller whether a Git snapshot alone restores a path (legacy/shadow merging).
 * - `rewindSymbol` splices exactly one tree-sitter node (function / class / method / component
 *   binding, matched by name and kind; `function` and `function_binding` are one kind) from the
 *   pre-turn content into the current file, keeping every sibling edit and the file's current
 *   line endings; ambiguity, absence, a changed lexical owner (enclosing declarations by name and
 *   kind family) or a span without exact offsets refuses and writes nothing.
 * - Captures before a brokered write / native permission are provisional (`release: false`) until
 *   the caller commits the mutation (`markReleased`); `gitTopLevel` reports a path's checkout.
 * - Every git call is argv-only through `GitExecFn` (`git.exe` or `wsl.exe -d <distro> --exec`);
 *   WSL env (`GIT_INDEX_FILE`) is passed with `env K=V` inside the distro.
 * @consumers `DurableChatService` (pre-mutation hooks, `turn.rewind`, `checkpoint.list`),
 *   Subagent `isolated-worktree` runs, Multi-Run + Fusion, Chat-Linked Git Blame,
 *   `packages/engine/test/checkpoints-worktrees.test.ts`,
 *   `packages/engine/test/checkpoints-worktrees-capture-evidence.integration.test.ts`
 */
export class CheckpointManager {
  private readonly store: AsyncCheckpointStore;
  private readonly execGit: GitExecFn;
  private readonly resolveRoute: (root: string, distro?: string) => GitRoute;
  private readonly onEvent?: CheckpointManagerOptions['onEvent'];
  private readonly log: (message: string) => void;
  private readonly maxUntrackedFiles: number;
  private readonly maxUntrackedBytes: number;
  private readonly inFlight = new Map<string, Promise<CheckpointRecord | null>>();
  private readonly resolved = new Map<string, CheckpointRecord>();
  /** Turns with at least one mutation released against their checkpoint (never discarded). */
  private readonly released = new Set<string>();
  /** Turns whose checkpoint row this process inserted (only these may be discarded). */
  private readonly createdHere = new Set<string>();
  /** Discards in progress; `ensureCheckpoint` waits for them before capturing again. */
  private readonly discarding = new Map<string, Promise<boolean>>();
  /** First capture of this process replays ref intents a stopped process left behind. */
  private reconciled: Promise<void> | null = null;
  /** Cached checkout case-insensitivity per canonical `fsTop`, avoiding repeated `git config` spawns. */
  private readonly caseInsensitiveCache = new Map<string, boolean>();

  constructor(options: CheckpointManagerOptions) {
    this.store = options.store;
    this.execGit = options.execGit ?? defaultGitExec;
    this.resolveRoute = options.resolveRoute ?? resolveGit;
    this.onEvent = options.onEvent;
    this.log = options.log ?? ((m) => console.warn(`[checkpoints] ${m}`));
    this.maxUntrackedFiles = options.maxUntrackedFiles ?? CHECKPOINT_UNTRACKED_MAX_FILES;
    this.maxUntrackedBytes = options.maxUntrackedBytes ?? CHECKPOINT_UNTRACKED_MAX_BYTES;
  }

  /** True when this process already captured or resolved `(threadId, turnId)` (no I/O). */
  hasResolvedCheckpoint(threadId: string, turnId: string): boolean {
    return this.resolved.has(cacheKey(threadId, turnId));
  }

  /** The stored checkpoint for `(threadId, turnId)`, if any. */
  getCheckpoint(threadId: string, turnId: string): Promise<CheckpointRecord | null> {
    const cached = this.resolved.get(cacheKey(threadId, turnId));
    if (cached) return Promise.resolve(cached);
    return this.store.getCheckpoint({ threadId, turnId });
  }

  /** Checkpoints of `threadId`, oldest first. */
  listCheckpoints(threadId: string): Promise<CheckpointRecord[]> {
    return this.store.listCheckpoints({ threadId });
  }

  /**
   * Top-level of the Git checkout containing `path` as this process's fs sees it (UNC for WSL),
   * or `null` when `path` is not inside a checkout or git fails. Never throws.
   */
  async gitTopLevel(path: string, distro?: string): Promise<string | null> {
    try {
      return (await this.gitContext(path, distro))?.fsTop ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Like `gitTopLevel`, but tells a confirmed non-Git directory (`none`: Git ran and reported
   * "not a git repository") apart from a failed lookup (`unknown`: no route, spawn failure, or any
   * other Git error), so callers can refuse when checkout identity cannot be established.
   */
  async probeGitTopLevel(
    path: string,
    distro?: string,
  ): Promise<
    | { readonly state: 'repo'; readonly top: string }
    | { readonly state: 'none' }
    | { readonly state: 'unknown' }
  > {
    let route: GitRoute;
    try {
      route = this.resolveRoute(path, distro);
    } catch {
      return { state: 'unknown' };
    }
    const res = await this.git(route, ['rev-parse', '--show-toplevel'], { env: PROBE_ENV }).catch(
      () => null,
    );
    if (!res) return { state: 'unknown' };
    if (res.exitCode !== 0) {
      return /not a git repository/i.test(res.stderr) ? { state: 'none' } : { state: 'unknown' };
    }
    const gitTop = res.stdout.split(/\r?\n/, 1)[0]?.trim();
    if (!gitTop) return { state: 'unknown' };
    try {
      const top =
        route.env === 'wsl' ? toWslUnc(route.distro, gitTop) : safeRealpath(normalize(gitTop));
      return { state: 'repo', top };
    } catch {
      return { state: 'unknown' };
    }
  }

  /** The unfinished rewind attempt of `checkpointId` (its target, steps, legacy paths), if any. */
  getRewindProgress(checkpointId: string): Promise<RewindProgressRecord | null> {
    return this.store.getRewindProgress({ checkpointId });
  }

  /** All unfinished rewind attempts persisted in the store (survives restarts). */
  listOpenRewindAttempts(): Promise<OpenRewindAttempt[]> {
    return this.store.listOpenRewindAttempts();
  }

  /**
   * Durably records legacy-store paths (shadow-root coordinates) a mixed rewind restored under the
   * open attempt of `checkpointId`, so a retry — also after a restart — skips them. Dropped with
   * the attempt (`completeRewind`).
   */
  async recordLegacyRewindProgress(
    checkpointId: string,
    relPaths: readonly string[],
  ): Promise<void> {
    if (relPaths.length === 0) return;
    await this.store.markRewindLegacyPathsCompleted({ checkpointId, relPaths });
  }

  /**
   * Write-ahead for a legacy restore (shadow-root coordinates): recorded before the file is
   * touched, so a retry after a stop can tell "maybe applied" from "never started".
   */
  async recordLegacyRewindPending(
    checkpointId: string,
    relPaths: readonly string[],
  ): Promise<void> {
    if (relPaths.length === 0) return;
    await this.store.markRewindLegacyPathsPending({ checkpointId, relPaths });
  }

  /** Drops pending legacy steps whose restore was skipped before it touched the file. */
  async clearLegacyRewindPending(checkpointId: string, relPaths: readonly string[]): Promise<void> {
    if (relPaths.length === 0) return;
    await this.store.clearRewindLegacyPathsPending({ checkpointId, relPaths });
  }

  /**
   * Drops the open rewind attempt of `checkpointId` without writing any file (a stuck attempt whose
   * interrupted step cannot be verified). `false` when the reset itself failed.
   */
  async resetRewindAttempt(checkpointId: string): Promise<boolean> {
    try {
      await this.store.clearRewindProgress({ checkpointId });
      return true;
    } catch {
      return false;
    }
  }

  /** Blobs stored for `checkpointId` (used when merging shadow and legacy rewind coverage). */
  listCheckpointBlobs(checkpointId: string): Promise<CheckpointBlobRecord[]> {
    return this.store.listBlobs({ checkpointId });
  }

  /**
   * True when a rewind of `record` restores `relPath` (`/`-separated, relative to
   * `record.worktreeRoot`) from its Git snapshot alone, without a blob: tracked in the shadow
   * commit, or (complete untracked capture) a path that was not ignored-and-present at capture (per
   * the recorded listing) and is not ignored now. Always `false` for `blobs`
   * checkpoints and when git fails (callers then fall back to per-file snapshots).
   * With `strict`, a failed probe (no Git context, a failed `ls-tree` / `check-ignore`, a store
   * read error) throws instead, so a caller choosing between this snapshot and another store can
   * refuse rather than mistake "unknown" for "not covered".
   */
  async coversPath(
    record: CheckpointRecord,
    relPath: string,
    options: { readonly strict?: boolean } = {},
  ): Promise<boolean> {
    if (options.strict) return this.coveredBySnapshot(record, relPath, true);
    try {
      return await this.coveredBySnapshot(record, relPath);
    } catch {
      return false;
    }
  }

  /**
   * Takes the turn's single shadow snapshot if it does not exist yet; concurrent and repeated
   * calls share one capture. Never throws: a failed capture is logged and returns `null` so the
   * mutation still proceeds. `release: true` marks a mutation as released against the checkpoint
   * (a mutating brokered `terminal/create`), so `discardIfUnreleased` keeps it; brokered writes and
   * native permission requests omit it (provisional) and call `markReleased` once the mutation is
   * actually committed (write attempted / allow reply about to be sent).
   */
  ensureCheckpoint(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly distro?: string;
    readonly release?: boolean;
  }): Promise<CheckpointRecord | null> {
    const key = cacheKey(input.threadId, input.turnId);
    if (input.release) this.released.add(key);
    const discarding = this.discarding.get(key);
    if (discarding) return discarding.then(() => this.ensureCheckpoint(input));
    const cached = this.resolved.get(key);
    if (cached) return Promise.resolve(cached);
    const pending = this.inFlight.get(key);
    if (pending) return pending;
    const run = this.captureOnce(input)
      .catch((err: unknown) => {
        this.log(`capture failed (${err instanceof Error ? err.name : 'error'})`);
        return null;
      })
      .then((captured) => {
        this.inFlight.delete(key);
        if (!captured) return null;
        if (captured.created) this.createdHere.add(key);
        this.remember(key, captured.record);
        return captured.record;
      });
    this.inFlight.set(key, run);
    return run;
  }

  /**
   * Replays write-ahead ref intents (`checkpoint_ref_intents`): an intent whose ref a checkpoint
   * row owns is dropped; otherwise the ref (still at the recorded snapshot) is deleted and then the
   * intent. A ref that moved, a lookup that does not prove the ref absent, or a delete that
   * fails, keeps its intent for the next start. Runs
   * once per process before the first capture; callable directly. Never throws.
   */
  async reconcileRefIntents(): Promise<void> {
    let intents: Awaited<ReturnType<AsyncCheckpointStore['listRefIntents']>>;
    try {
      intents = await this.store.listRefIntents();
    } catch {
      this.log('ref intent listing failed');
      return;
    }
    for (const intent of intents) await this.reconcileRefIntent(intent);
  }

  /**
   * Resolves one ref intent (see {@link reconcileRefIntents}); `true` when the intent is gone
   * (owned by a row, or the ref confirmed absent / deleted). Never throws.
   */
  private async reconcileRefIntent(intent: CheckpointRefIntent): Promise<boolean> {
    try {
      const owner = await this.store.getCheckpoint({
        threadId: intent.threadId,
        turnId: intent.turnId,
      });
      if (owner?.gitRef === intent.gitRef) {
        await this.store.deleteRefIntent({ gitRef: intent.gitRef });
        return true;
      }
      const ctx = await this.gitContext(intent.worktreeRoot);
      if (!ctx) return false;
      const lookup = await this.git(ctx.topRoute, ['rev-parse', '--verify', '-q', intent.gitRef]);
      // `--verify -q` exits 1 with no output exactly when the ref is absent; any other outcome
      // (an error exit, unexpected output) cannot confirm absence, so the intent is kept.
      const current = lookup.exitCode === 0 ? firstOid(lookup.stdout) : null;
      const confirmedAbsent =
        lookup.exitCode === 1 && lookup.stdout.trim() === '' && lookup.stderr.trim() === '';
      if (current === null && !confirmedAbsent) return false;
      if (current !== null && current !== intent.treeOid) return false;
      if (current !== null) {
        const res = await this.git(ctx.topRoute, [
          'update-ref',
          '-d',
          intent.gitRef,
          intent.treeOid,
        ]);
        if (res.exitCode !== 0) {
          this.log('update-ref -d failed while reconciling a checkpoint ref');
          return false;
        }
      }
      await this.store.deleteRefIntent({ gitRef: intent.gitRef });
      return true;
    } catch {
      this.log('checkpoint ref reconcile failed');
      return false;
    }
  }

  /**
   * Records that a mutation of `(threadId, turnId)` was released (e.g. a native permission was
   * granted), so its checkpoint is a real baseline and `discardIfUnreleased` keeps it.
   */
  markReleased(threadId: string, turnId: string): void {
    this.released.add(cacheKey(threadId, turnId));
  }

  /**
   * Deletes the turn's checkpoint (row, blobs, rewind progress, `refs/usagii-checkpoints/…` ref)
   * when it was created by this process, no mutation was released against it, no capture or
   * discard is in flight, and it is not rewound. Used when a native permission request that
   * triggered the capture is cancelled, so the next mutation captures a fresh baseline. Returns
   * `true` only when a checkpoint was deleted. Never throws.
   */
  discardIfUnreleased(threadId: string, turnId: string): Promise<boolean> {
    const key = cacheKey(threadId, turnId);
    if (
      this.released.has(key) ||
      this.inFlight.has(key) ||
      this.discarding.has(key) ||
      !this.createdHere.has(key)
    ) {
      return Promise.resolve(false);
    }
    // The checkpoint stays provisional (`createdHere`, cached) until its row is really deleted:
    // a discard that fails before that (e.g. the intent write rejects) leaves it discardable, and
    // `ensureCheckpoint` waits on `discarding` meanwhile, so the cache is never reused mid-discard.
    const forget = (): void => {
      this.resolved.delete(key);
      this.createdHere.delete(key);
    };
    const cached = this.resolved.get(key);
    const run = (async (): Promise<boolean> => {
      const record = cached ?? (await this.store.getCheckpoint({ threadId, turnId }));
      if (!record || record.rewoundAt !== null) {
        forget();
        return false;
      }
      const ref = record.gitRef && record.treeOid ? record.gitRef : null;
      // Write-ahead: once the row is gone only the intent still names the ref, so a failed delete
      // or a stop in between is replayed by `reconcileRefIntents` on the next start.
      if (ref && record.treeOid) {
        try {
          await this.store.recordRefIntent({
            gitRef: ref,
            threadId,
            turnId,
            worktreeRoot: record.worktreeRoot,
            treeOid: record.treeOid,
          });
        } catch {
          // Nothing was deleted, and the checkpoint is still provisional (see `forget`): a later
          // discard can still remove it, and the next mutation does not reuse it unawares.
          this.log('ref intent write failed; discard skipped');
          return false;
        }
      }
      const deleted = await this.store.deleteCheckpoint({ checkpointId: record.checkpointId });
      forget();
      if (ref && record.treeOid) {
        try {
          const ctx = await this.gitContext(record.worktreeRoot);
          const res = ctx
            ? await this.git(ctx.topRoute, ['update-ref', '-d', ref, record.treeOid])
            : null;
          if (res?.exitCode === 0) {
            await this.store.deleteRefIntent({ gitRef: ref });
          } else {
            this.log('update-ref -d failed for a discarded checkpoint; retried on next start');
          }
        } catch {
          // The row is gone; the intent still names the ref for the next start.
          this.log('ref cleanup failed for a discarded checkpoint; retried on next start');
        }
      }
      return deleted;
    })()
      .catch((err: unknown) => {
        this.log(`discard failed (${err instanceof Error ? err.name : 'error'})`);
        return false;
      })
      .finally(() => {
        this.discarding.delete(key);
      });
    this.discarding.set(key, run);
    return run;
  }

  /**
   * First-touch pre-edit bytes of one file about to be written (ensures the checkpoint first and
   * marks a mutation released). Git roots keep these for ignored paths; non-Git roots rely on them
   * entirely. Returns the checkpoint even when the file's bytes were not stored (oversized or
   * non-regular file); use {@link capturePreEditDetailed} to tell those cases apart.
   */
  async capturePreEdit(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly distro?: string;
    /** Absolute (already contained) path about to be written. */
    readonly filePath: string;
  }): Promise<CheckpointRecord | null> {
    return (await this.capturePreEditDetailed(input)).record;
  }

  /**
   * Like {@link capturePreEdit}, but also reports whether the file itself can be restored by a
   * rewind of this checkpoint. `captured` is `true` when its pre-edit bytes (or its absence) are
   * stored as a blob, or when the Git snapshot covers it: tracked in the shadow commit, or — with a
   * complete untracked capture — a non-ignored path the tree restore puts back. `captured: false`
   * with a `record` means the checkpoint exists but this file was not saved (oversized, not a
   * regular file, outside the root, ignored and too large, read failure); callers should fall back
   * to another per-file store. `record: null` means no checkpoint could be taken. `release: false`
   * (native permission requests not yet answered) stores the blob without marking a mutation
   * released, so `discardIfUnreleased` can still drop the checkpoint; default `true`.
   */
  async capturePreEditDetailed(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly distro?: string;
    /** Absolute (already contained) path about to be written. */
    readonly filePath: string;
    readonly release?: boolean;
  }): Promise<{ readonly record: CheckpointRecord | null; readonly captured: boolean }> {
    const record = await this.ensureCheckpoint({ ...input, release: input.release ?? true });
    if (!record) return { record: null, captured: false };
    // Resolve realpaths so 8.3 short names (e.g. Windows CI `RUNNER~1`) vs long names never yield `../`.
    const rootForRel = safeRealpath(record.worktreeRoot);
    const fileForRel = safeRealpathOrAncestor(input.filePath);
    const rel = toPosixRel(relative(rootForRel, fileForRel));
    if (!rel || rel.startsWith('../') || rel === '..' || isAbsolute(rel)) {
      return { record, captured: false };
    }
    if (await this.store.hasBlob({ checkpointId: record.checkpointId, relPath: rel })) {
      return { record, captured: true };
    }
    let st: ReturnType<typeof lstatSync> | null;
    try {
      st = lstatSync(input.filePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        st = null;
      } else {
        this.log(`pre-edit stat failed (${code ?? 'error'})`);
        return { record: null, captured: false };
      }
    }
    let blob: CheckpointBlobInput;
    if (st === null) {
      blob = { relPath: rel, source: 'touched', existed: false, sha256: null, content: null };
    } else {
      if (!st.isFile() || st.size > CHECKPOINT_TOUCHED_MAX_BYTES) {
        return { record, captured: await this.coveredBySnapshot(record, rel) };
      }
      let content: Uint8Array;
      try {
        content = new Uint8Array(readFileSync(input.filePath));
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        this.log(`pre-edit read failed (${code ?? 'error'})`);
        return { record: null, captured: false };
      }
      blob = {
        relPath: rel,
        source: 'touched',
        existed: true,
        sha256: sha256Hex(content),
        content,
      };
    }
    await this.store.putBlobs({ checkpointId: record.checkpointId, blobs: [blob] });
    return { record, captured: true };
  }

  /** True when the root has uncommitted (staged, unstaged or untracked) changes. */
  async hasUncommittedChanges(worktreeRoot: string, distro?: string): Promise<boolean> {
    const ctx = await this.gitContext(worktreeRoot, distro);
    if (!ctx) return false;
    const res = await this.git(
      ctx.topRoute,
      ['status', '--porcelain', '-z', '--untracked-files=normal'],
      { env: READ_ENV },
    );
    return res.exitCode === 0 && res.stdout.length > 0;
  }

  /**
   * Full-turn rewind: restores the filesystem to its state before `turnId`'s first mutation and
   * marks that checkpoint and every later same-worktree checkpoint rewound once all paths succeed.
   *
   * Progress is durable and write-ahead (`CheckpointStore.beginRewindAttempt` before the first
   * write; each step marked pending before it touches the filesystem and done after), so a partial
   * restore stays retryable — also after a restart — without re-overwriting completed paths or
   * blindly replaying a step whose outcome is unknown. A stuck attempt — a pending step not
   * already in its target state, a same-worktree checkpoint the first attempt did not cover, or
   * an attempt opened for another `targetTurnId` — is reset: its progress is cleared without
   * writing any file and the result is `rewound: false`, `skippedReasons._ =
   * 'rewind_attempt_reset'`, `skippedFiles` = the cleared attempt's completed/pending paths
   * (possibly partly restored; capped at {@link REWIND_RESET_MAX_FILES}). The next call runs a
   * fresh attempt. If clearing fails: `'rewind_attempt_reset_failed'`, nothing changed.
   *
   * `deferCompletion: true` performs the restore but does not mark checkpoints rewound or emit
   * `checkpoint_rewound`; on success the result has `completionPending: true` and
   * `downstreamCheckpointIds`, which the caller passes to {@link completeRewind} once its other
   * restores (e.g. the legacy per-file store) succeeded. Until then the progress is kept, so
   * repeated deferred calls do not rewrite completed paths.
   */
  async rewindToTurn(
    threadId: string,
    turnId: string,
    options: {
      readonly deferCompletion?: boolean;
      /**
       * The turn the caller asked to rewind to (default `turnId`), e.g. a legacy-only turn before
       * this shadow checkpoint. Recorded with the attempt; an unfinished attempt for a different
       * target is reset (`rewind_attempt_reset`).
       */
      readonly targetTurnId?: string;
    } = {},
  ): Promise<CheckpointRewindResult> {
    const target = await this.store.getCheckpoint({ threadId, turnId });
    if (!target) return refused('no_checkpoint');
    if (target.rewoundAt !== null) return refused('already_rewound');
    const targetTurnId = options.targetTurnId ?? turnId;
    const all = await this.store.listCheckpoints({ threadId });
    const startIdx = all.findIndex((c) => c.checkpointId === target.checkpointId);
    const downstream = all
      .slice(startIdx)
      .filter((c) => c.rewoundAt === null && sameWorktreeRoot(c.worktreeRoot, target.worktreeRoot));
    const downstreamIds = downstream.map((c) => c.checkpointId);

    const prior = await this.store.getRewindProgress({ checkpointId: target.checkpointId });
    // A stuck earlier attempt (another target, new downstream checkpoint, or a step whose outcome
    // is unknown and that is not in its target state) is reset instead of refused forever: its
    // progress is dropped without writing any file, and the next request runs a fresh attempt.
    const resetAttempt = async (stale: RewindProgressRecord): Promise<CheckpointRewindResult> => {
      try {
        await this.store.clearRewindProgress({ checkpointId: target.checkpointId });
      } catch {
        return refused('rewind_attempt_reset_failed');
      }
      return {
        ...refused('rewind_attempt_reset'),
        skippedFiles: rewindResetPaths(stale.completedPaths, stale.pendingPaths),
      };
    };
    if (prior) {
      if (prior.targetTurnId === null || prior.targetTurnId !== targetTurnId) {
        return resetAttempt(prior);
      }
      const covered = new Set(prior.downstreamCheckpointIds);
      if (downstreamIds.length !== covered.size || downstreamIds.some((id) => !covered.has(id))) {
        return resetAttempt(prior);
      }
    }
    const targetBlobs = await this.store.listBlobs({ checkpointId: target.checkpointId });
    const touched = await this.earliestTouchedBlobs(downstream);
    if (target.kind === 'git' && target.treeOid && target.untrackedComplete) {
      // A first-touch blob (the target's or a later turn's) of a path the target's capture proves
      // absent (not in the shadow tree, not captured untracked, not ignored-and-present) recorded a
      // file created after the target was captured (e.g. terminal output): the rewind removes that
      // file instead of writing the blob back. This also covers a later blob of a path that is
      // ignored under the target's rules, which the tree restore never touches.
      const absent = await this.absentAtCaptureTargetBlobs(target, targetBlobs, [
        ...touched.values(),
      ]);
      if (absent === null) return refused('git_failed');
      for (const blob of absent) touched.set(blob.relPath, blob);
    }
    if (prior && prior.pendingPaths.length > 0) {
      // A path whose restore started and was never recorded is never replayed: unless it already
      // is in its target state, the attempt is stuck and is reset before anything is written.
      const capturedUntracked = new Map(
        target.kind === 'git' && target.treeOid
          ? targetBlobs.filter((b) => b.source === 'untracked').map((b) => [b.relPath, b])
          : [],
      );
      for (const rel of prior.pendingPaths) {
        const blob = capturedUntracked.get(rel) ?? touched.get(rel);
        if (!blob || !this.blobAlreadyApplied(target.worktreeRoot, blob)) {
          return resetAttempt(prior);
        }
      }
    }
    const completed = new Set(prior?.completedPaths ?? []);
    const unknownOutcome = new Set(prior?.pendingPaths ?? []);
    let attemptOpen = prior !== null;
    const openAttempt = async (): Promise<void> => {
      if (attemptOpen) return;
      await this.store.beginRewindAttempt({
        checkpointId: target.checkpointId,
        downstreamCheckpointIds: downstreamIds,
        targetTurnId,
      });
      attemptOpen = true;
    };

    const restored = new Set<string>();
    const removed = new Set<string>();
    const skippedReasons: Record<string, string> = Object.create(null);
    const checkpointId = target.checkpointId;
    const apply = async (blob: CheckpointBlobRecord): Promise<void> => {
      if (completed.has(blob.relPath)) return;
      if (unknownOutcome.has(blob.relPath)) {
        // An earlier attempt started this path and never recorded the outcome (e.g. a crash):
        // never replay it; it counts as done only if the file already is in the target state.
        if (this.blobAlreadyApplied(target.worktreeRoot, blob)) {
          completed.add(blob.relPath);
          await this.store.markRewindPathsCompleted({ checkpointId, relPaths: [blob.relPath] });
        } else {
          skippedReasons[blob.relPath] = 'rewind_step_conflict';
        }
        return;
      }
      // Write-ahead: the path is pending before the filesystem is touched.
      await this.store.markRewindPathsPending({
        checkpointId,
        relPaths: [blob.relPath],
        pending: true,
      });
      if (this.applyBlob(target.worktreeRoot, blob, restored, removed, skippedReasons)) {
        completed.add(blob.relPath);
        await this.store.markRewindPathsCompleted({ checkpointId, relPaths: [blob.relPath] });
      } else {
        // Skipped without writing (or the write failed before replacing the file): not pending.
        await this.store.markRewindPathsPending({
          checkpointId,
          relPaths: [blob.relPath],
          pending: false,
        });
      }
    };

    if (target.kind === 'git' && target.treeOid) {
      const ctx = await this.gitContext(target.worktreeRoot);
      if (!ctx) return refused('not_a_git_repo');
      const untracked = targetBlobs.filter((b) => b.source === 'untracked');
      const untrackedPaths = new Set(untracked.map((b) => b.relPath));
      // The target's own first-touch blobs are kept even when the turn changed ignore rules: an
      // `existed` blob there is restored only when the capture cannot prove the path absent (an
      // absent one was turned into a removal above).
      const targetTouched = new Set(
        targetBlobs.filter((b) => b.source === 'touched').map((b) => b.relPath),
      );
      const candidates = [...touched.values()].filter((b) => !untrackedPaths.has(b.relPath));
      // Use checkout-aware absence so a later absence blob whose path aliases a tracked target
      // file on a case-insensitive checkout (e.g. `foo.txt` vs tracked `Foo.txt`) is excluded from
      // `notInTree` and never deletes the tracked file the tree step just restored.
      const absentFromTree = await this.pathsAbsentFromTree(
        ctx,
        target.treeOid,
        candidates.map((b) => b.relPath),
      );
      if (absentFromTree === null) return refused('git_failed');
      const notInTree = candidates.filter((b) => absentFromTree.has(b.relPath));
      const later = notInTree.filter((b) => !targetTouched.has(b.relPath));
      // Capture-time ignored listing (v33) decides whether a later blob's path existed (ignored)
      // at the target, independent of later edits to `.git/info/exclude` or `core.excludesFile`.
      // Only pre-v33 rows (no listing) fall back to live `check-ignore` — and fail closed before
      // any write if `check-ignore` cannot run at all.
      const ignoredListing =
        target.untrackedComplete && later.length > 0
          ? await this.store.getCheckpointIgnoredPaths({ checkpointId })
          : null;
      if (
        target.untrackedComplete &&
        later.length > 0 &&
        ignoredListing === null &&
        (await this.ignoredPaths(
          ctx,
          later.map((b) => b.relPath),
        )) === null
      ) {
        return refused('git_failed');
      }

      if (!(prior?.treeRestored ?? false)) {
        if (prior?.treePending) {
          // The checkout started in an earlier attempt and its outcome is unknown: replaying it
          // could overwrite later edits, so it only counts as done when nothing differs.
          const check = await this.restoreTree(ctx, target, untrackedPaths, { dryRun: true });
          if (!check.ok || check.restored.length > 0 || check.removed.length > 0) {
            return resetAttempt(prior);
          }
          await this.store.markRewindTreeRestored({ checkpointId });
        } else {
          const fresh = !attemptOpen;
          await openAttempt();
          let changes: Awaited<ReturnType<CheckpointManager['restoreTree']>>;
          try {
            // Write-ahead: pending is recorded right before the checkout touches any file.
            changes = await this.restoreTree(ctx, target, untrackedPaths, {
              beforeCheckout: () =>
                this.store.markRewindTreePending({ checkpointId, pending: true }),
            });
          } catch (err) {
            // A failure before checkout wrote nothing: a fresh attempt leaves no trace; otherwise
            // the step stays pending (its outcome is unknown) for the next attempt to verify.
            if (err instanceof TreeRestoreRefused) {
              if (fresh) await this.store.clearRewindProgress({ checkpointId });
              else await this.store.markRewindTreePending({ checkpointId, pending: false });
              return refused('git_failed');
            }
            throw err;
          }
          if (!changes.ok) {
            // Refused before checkout: nothing was written, so a fresh attempt leaves no trace.
            if (fresh) await this.store.clearRewindProgress({ checkpointId });
            else await this.store.markRewindTreePending({ checkpointId, pending: false });
            return refused(changes.reason);
          }
          await this.store.markRewindTreeRestored({ checkpointId });
          for (const p of changes.restored) restored.add(p);
          for (const p of changes.removed) removed.add(p);
        }
      }
      for (const blob of untracked) await apply(blob);

      let replay = notInTree;
      if (target.untrackedComplete && later.length > 0) {
        if (ignoredListing !== null) {
          // Capture-time evidence: a later blob whose path was ignored-and-present at capture is
          // replayed even if `.git/info/exclude` or `core.excludesFile` changed since. A path
          // proved absent at capture was already turned into a removal (`!existed`) above and is
          // kept so ignored files created after the target are deleted; any other `existed` later
          // blob (e.g. case alias of a tracked file) is dropped.
          const caseInsensitive = await this.isCaseInsensitiveWorktree(ctx);
          const mayHaveExisted = ignoredAtCaptureMatcher(ignoredListing, caseInsensitive);
          const filtered: CheckpointBlobRecord[] = [];
          for (const b of replay) {
            if (targetTouched.has(b.relPath)) {
              filtered.push(b);
            } else if (mayHaveExisted(b.relPath)) {
              if (!b.existed) {
                // Target capture recorded this ignored path as present (with no content copy),
                // while a later turn only recorded its absence: deleting it would destroy a file
                // the target checkpoint knows existed. Report a conflict instead.
                if (!completed.has(b.relPath)) {
                  skippedReasons[b.relPath] = 'rewind_step_conflict';
                }
              } else {
                filtered.push(b);
              }
            } else if (!b.existed) {
              filtered.push(b);
            }
          }
          replay = filtered;
        } else {
          // Pre-v33 fallback (no capture-time listing): judge by the target's restored ignore
          // files after the tree and untracked restore.
          const ignored = await this.ignoredPaths(
            ctx,
            later.map((b) => b.relPath),
          );
          if (ignored === null) {
            // Fail closed per path (the tree is already restored, so this is no whole refusal).
            for (const b of later) {
              if (!completed.has(b.relPath)) skippedReasons[b.relPath] = 'git_failed';
            }
            replay = replay.filter((b) => targetTouched.has(b.relPath));
          } else {
            replay = replay.filter((b) => targetTouched.has(b.relPath) || ignored.has(b.relPath));
          }
        }
      }
      for (const blob of replay) await apply(blob);
    } else {
      await openAttempt();
      for (const blob of touched.values()) await apply(blob);
    }

    const skippedFiles = Object.keys(skippedReasons).sort();
    if (skippedFiles.length > 0) {
      return {
        rewound: false,
        restoredFiles: [...restored].sort(),
        removedFiles: [...removed].sort(),
        skippedFiles,
        skippedReasons,
        rewoundTurnIds: [],
      };
    }

    const result: CheckpointRewindResult = {
      rewound: true,
      restoredFiles: [...restored].sort(),
      removedFiles: [...removed].sort(),
      skippedFiles,
      skippedReasons,
      rewoundTurnIds: downstream.map((c) => c.turnId),
      downstreamCheckpointIds: downstreamIds,
    };
    if (options.deferCompletion) return { ...result, completionPending: true };
    await this.completeRewind(threadId, turnId, downstreamIds, {
      restoredCount: result.restoredFiles.length,
      removedCount: result.removedFiles.length,
    });
    return result;
  }

  /**
   * Finishes a rewind started with `rewindToTurn(..., { deferCompletion: true })`: marks
   * `checkpointIds` (its `downstreamCheckpointIds`) rewound by `turnId`, drops the persisted
   * progress, clears caches and emits one `checkpoint_rewound` event. Idempotent: ids that are
   * already rewound are skipped, and nothing is emitted when none changed. Returns the turn ids
   * that were marked, oldest first.
   */
  async completeRewind(
    threadId: string,
    turnId: string,
    checkpointIds: readonly string[],
    counts: { readonly restoredCount?: number; readonly removedCount?: number } = {},
  ): Promise<{ readonly rewoundTurnIds: readonly string[] }> {
    const ids = new Set(checkpointIds);
    const pending = (await this.store.listCheckpoints({ threadId })).filter(
      (c) => ids.has(c.checkpointId) && c.rewoundAt === null,
    );
    if (pending.length === 0) return { rewoundTurnIds: [] };
    // Throws when the durable mark fails: progress is then kept, so a retry can finish it. The
    // mark drops the attempt's progress (shadow and legacy) in the same transaction.
    await this.store.markRewound({
      checkpointIds: pending.map((c) => c.checkpointId),
      rewoundByTurnId: turnId,
    });
    try {
      const target = await this.store.getCheckpoint({ threadId, turnId });
      if (target) await this.store.clearRewindProgress({ checkpointId: target.checkpointId });
    } catch {
      // Already cleared with the mark for every covered id; this is housekeeping only.
    }
    for (const c of pending) this.resolved.delete(cacheKey(threadId, c.turnId));
    const rewoundTurnIds = pending.map((c) => c.turnId);
    await this.emit({
      kind: 'checkpoint_rewound',
      threadId,
      turnId,
      mode: 'turn',
      rewoundTurnIds,
      restoredCount: counts.restoredCount ?? 0,
      removedCount: counts.removedCount ?? 0,
    });
    return { rewoundTurnIds };
  }

  /**
   * AST-scoped rollback: replaces only the exact source span of `symbolName` in `filePath`
   * (relative to the checkpoint root) with its pre-turn version, leaving sibling edits and
   * surrounding line endings in place. Rejects if the file changed while reading/parsing.
   */
  async rewindSymbol(
    threadId: string,
    turnId: string,
    filePath: string,
    symbolName: string,
    options: {
      readonly kind?: string;
      /**
       * Caller's authority check on the resolved target (e.g. "inside the thread's bound folder").
       * Run on the path as resolved again right before the write, so a directory swapped on the
       * way since the caller's own check cannot redirect the write: `worktree_mismatch` then.
       */
      readonly targetAllowed?: (absPath: string) => boolean;
    } = {},
  ): Promise<SymbolRewindResult> {
    const record = await this.store.getCheckpoint({ threadId, turnId });
    if (!record) return { reverted: false, reason: 'no_checkpoint' };
    const rel = toPosixRel(filePath);
    if (!gitRelativePathSchema.safeParse(rel).success) {
      return { reverted: false, reason: 'invalid_path' };
    }
    let absPath: string;
    try {
      // Exact resolution: a name the host cannot represent (e.g. a leading/trailing space) is
      // refused rather than trimmed onto another file.
      absPath = resolveExactContainedPath(record.worktreeRoot, rel, { forWrite: true });
    } catch {
      return { reverted: false, reason: 'invalid_path' };
    }
    // Not a regular file (a directory, FIFO, …) or unreadable: a typed refusal, never a throw.
    const current = readRegularFileUtf8(absPath);
    if (current === null) return { reverted: false, reason: 'file_missing' };
    const before = await this.preTurnContent(record, rel);
    if (before === null) return { reverted: false, reason: 'symbol_not_in_checkpoint' };

    // Exact kind takes precedence; `function` ↔ `function_binding` fallback only when no exact match exists.
    const kindFamily = (kind: string): string => (kind === 'function_binding' ? 'function' : kind);
    const pick = (byName: SymbolRange[]): SymbolRange[] => {
      if (!options.kind) return byName;
      const exact = byName.filter((s) => s.kind === options.kind);
      if (exact.length > 0) return exact;
      const wantFamily = kindFamily(options.kind);
      return byName.filter((s) => kindFamily(s.kind) === wantFamily);
    };
    const named = (symbols: SymbolRange[]): SymbolRange[] =>
      symbols.filter((s) => s.name === symbolName);
    const [oldOutline, newOutline] = await Promise.all([
      extractFileOutline(rel, before, { includeFunctionBindings: true }),
      extractFileOutline(rel, current, { includeFunctionBindings: true }),
    ]);
    const oldNamed = named(oldOutline);
    const newNamed = named(newOutline);
    const oldNode = outermostUnique(pick(oldNamed));
    const newNode = outermostUnique(pick(newNamed));
    if (oldNode === 'ambiguous' || newNode === 'ambiguous') {
      return { reverted: false, reason: 'symbol_ambiguous' };
    }
    if (!oldNode) return { reverted: false, reason: 'symbol_not_in_checkpoint' };
    if (!newNode) return { reverted: false, reason: 'symbol_not_found' };
    // The kind filter can drop an enclosing same-name declaration of another kind (e.g. an outer
    // `function Foo` around a nested `const Foo`). Then the two selections need not denote the same
    // lexical declaration, so refuse rather than write a nested binding over a whole declaration.
    const nestedInSameName = (node: SymbolRange, all: readonly SymbolRange[]): boolean =>
      all.some((o) => o !== node && symbolContains(o, node));
    if (nestedInSameName(oldNode, oldNamed) || nestedInSameName(newNode, newNamed)) {
      return { reverted: false, reason: 'symbol_ambiguous' };
    }
    // Both selections must have the same lexical owner (the chain of enclosing declarations, by
    // name and kind family): a top-level `f` never stands for a nested `f` inside `wrapper`, or the
    // other way round. A changed owner is refused rather than guessed.
    const ownerChain = (node: SymbolRange, outline: readonly SymbolRange[]): string =>
      outline
        .filter((o) => o !== node && symbolContains(o, node))
        // Enclosing spans: outer first (earlier start, then later end).
        .sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine)
        .map((o) => `${kindFamily(o.kind)}:${o.name}`)
        .join('\u0000');
    if (ownerChain(oldNode, oldOutline) !== ownerChain(newNode, newOutline)) {
      return { reverted: false, reason: 'symbol_ambiguous' };
    }
    // An earlier (or same-line) declaration whose extent is unknown may enclose the selection, so
    // its owner chain is unknown, not empty: refuse rather than treat it as top-level.
    const ownershipUnknown = (node: SymbolRange, outline: readonly SymbolRange[]): boolean =>
      outline.some((o) => o !== node && o.extentUnknown === true && o.startLine <= node.startLine);
    if (ownershipUnknown(oldNode, oldOutline) || ownershipUnknown(newNode, newOutline)) {
      return { reverted: false, reason: 'unsupported_span' };
    }
    if (
      oldNode.startIndex === undefined ||
      oldNode.endIndex === undefined ||
      newNode.startIndex === undefined ||
      newNode.endIndex === undefined
    ) {
      return { reverted: false, reason: 'unsupported_span' };
    }

    const oldSlice = before.slice(oldNode.startIndex, oldNode.endIndex);
    const newSlice = current.slice(newNode.startIndex, newNode.endIndex);
    const targetEol = detectLineEnding(newSlice) ?? detectLineEnding(current);
    const replacement = targetEol ? applyLineEnding(oldSlice, targetEol) : oldSlice;
    const unchanged = newSlice === replacement;
    if (!unchanged) {
      // Resolve again at the write: the target must still be the file that was read, and still
      // pass the caller's authority check (a directory on the path may have changed meanwhile).
      let writePath: string;
      try {
        writePath = resolveExactContainedPath(record.worktreeRoot, rel, { forWrite: true });
      } catch {
        return { reverted: false, reason: 'invalid_path' };
      }
      if (options.targetAllowed && !options.targetAllowed(writePath)) {
        return { reverted: false, reason: 'worktree_mismatch' };
      }
      if (writePath !== absPath) return { reverted: false, reason: 'file_changed' };
      // Revalidate immediately before write so concurrent editor saves are never clobbered.
      if (!existsSync(absPath)) return { reverted: false, reason: 'file_missing' };
      // Re-read as a regular file: an entry replaced by a directory while parsing is a change.
      if (readRegularFileUtf8(absPath) !== current) {
        return { reverted: false, reason: 'file_changed' };
      }
      const next =
        current.slice(0, newNode.startIndex) + replacement + current.slice(newNode.endIndex);
      writeFileAtomic(absPath, next);
    }
    await this.emit({
      kind: 'checkpoint_rewound',
      threadId,
      turnId,
      mode: 'symbol',
      rewoundTurnIds: [],
      restoredCount: unchanged ? 0 : 1,
      removedCount: 0,
      filePath: rel,
      symbolName,
    });
    const replacedLineCount = replacement.split(/\r?\n/).length;
    return {
      reverted: true,
      filePath: rel,
      symbolName,
      startLine: newNode.startLine,
      endLine: newNode.startLine + replacedLineCount - 1,
      unchanged,
    };
  }

  // ---------------------------------------------------------------------------------------------

  private remember(key: string, record: CheckpointRecord): void {
    this.resolved.delete(key);
    this.resolved.set(key, record);
    if (this.resolved.size > RESOLVED_CACHE_MAX) {
      const oldest = this.resolved.keys().next().value;
      if (oldest !== undefined) this.resolved.delete(oldest);
    }
  }

  private async emit(event: CheckpointManagerEvent): Promise<void> {
    try {
      await this.onEvent?.(event);
    } catch {
      this.log(`event sink failed for ${event.kind}`);
    }
  }

  private async captureOnce(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly distro?: string;
  }): Promise<{ readonly record: CheckpointRecord; readonly created: boolean }> {
    this.reconciled ??= this.reconcileRefIntents();
    await this.reconciled;
    const existing = await this.store.getCheckpoint(input);
    if (existing) return { record: existing, created: false };

    const ctx = await this.gitContext(input.worktreeRoot, input.distro);
    const head = ctx
      ? firstOid(
          (await this.git(ctx.topRoute, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])).stdout,
        )
      : null;

    let kind: CheckpointKind = 'blobs';
    let root = input.worktreeRoot;
    let gitRef: string | null = null;
    let treeOid: string | null = null;
    let untrackedComplete = false;
    let blobs: CheckpointBlobInput[] = [];
    let ignoredPaths: string[] | null = null;

    if (ctx && head) {
      const shadow = await this.captureShadowOid(ctx, head);
      if (!shadow) {
        // Non-zero exit with tracked/unmerged changes (e.g. merge conflicts): never pin HEAD.
        this.log('git stash create failed; falling back to file blobs');
      } else {
        const ref = checkpointRefName(input.threadId, input.turnId);
        // An unresolved intent for this ref (an earlier interrupted capture, or a discard whose ref
        // delete failed) is the only record of the snapshot the ref may still pin: it is resolved
        // first and never replaced while unresolved — the capture then falls back to file blobs.
        const earlier = isValidBranchName(ref)
          ? await this.store.listRefIntents().catch(() => null)
          : [];
        const prior = earlier?.find((i) => i.gitRef === ref);
        const refFree =
          earlier !== null && (prior === undefined || (await this.reconcileRefIntent(prior)));
        if (!refFree)
          this.log('an unresolved checkpoint ref intent blocks this ref; using file blobs');
        // Write-ahead: the intent names the ref before it exists, so a stop or failed insert
        // after pinning never leaves an unowned snapshot of uncommitted contents behind.
        const intended =
          refFree &&
          isValidBranchName(ref) &&
          (await this.store
            .recordRefIntent({
              gitRef: ref,
              threadId: input.threadId,
              turnId: input.turnId,
              worktreeRoot: ctx.fsTop,
              treeOid: shadow,
            })
            .then(
              () => true,
              () => false,
            ));
        const pinned =
          intended && (await this.git(ctx.topRoute, ['update-ref', ref, shadow])).exitCode === 0;
        if (intended && !pinned) await this.store.deleteRefIntent({ gitRef: ref }).catch(() => 0);
        if (pinned) {
          kind = 'git';
          root = ctx.fsTop;
          gitRef = ref;
          treeOid = shadow;
          // The ref is pinned: a rejected listing (the Git runner rejects on timeout or output
          // overflow) only makes the capture incomplete, never drops the tracked snapshot.
          const captured = await this.captureUntracked(ctx).catch(() => ({
            blobs: [] as CheckpointBlobInput[],
            complete: false,
          }));
          blobs = captured.blobs;
          untrackedComplete = captured.complete;
          if (untrackedComplete) {
            // Without the ignored-and-present listing a rewind cannot prove that an uncaptured
            // path was absent at capture, so the capture does not vouch for absence at all.
            ignoredPaths = await this.captureIgnored(ctx).catch(() => null);
            if (ignoredPaths === null) {
              untrackedComplete = false;
              this.log('ignored listing unavailable; rewind will not delete new untracked files');
            }
          }
        } else {
          this.log('update-ref failed; falling back to file blobs');
        }
      }
    }

    let inserted: Awaited<ReturnType<AsyncCheckpointStore['insertCheckpoint']>>;
    try {
      inserted = await this.store.insertCheckpoint({
        checkpointId: randomUUID(),
        threadId: input.threadId,
        turnId: input.turnId,
        worktreeRoot: root,
        kind,
        gitRef,
        treeOid,
        headOid: head,
        untrackedComplete,
        blobs,
        ignoredPaths,
      });
    } catch (err) {
      // No row owns the pinned ref: delete it (and then the intent). A failed delete keeps the
      // intent so the next start removes the ref.
      if (ctx && gitRef && treeOid) {
        const res = await this.git(ctx.topRoute, ['update-ref', '-d', gitRef, treeOid]).catch(
          () => null,
        );
        if (res?.exitCode === 0) await this.store.deleteRefIntent({ gitRef }).catch(() => 0);
      }
      throw err;
    }
    const { record, created } = inserted;
    if (gitRef && (created || record.gitRef === gitRef)) {
      await this.store.deleteRefIntent({ gitRef }).catch(() => 0);
    }
    if (created) {
      await this.emit({
        kind: 'checkpoint_created',
        threadId: input.threadId,
        turnId: input.turnId,
        checkpointKind: record.kind,
        blobCount: record.blobCount,
      });
    } else if (ctx && record.gitRef && record.treeOid) {
      // Lost a race to another capture of the same turn: keep the ref on the stored snapshot.
      await this.git(ctx.topRoute, ['update-ref', record.gitRef, record.treeOid]);
    }
    return { record, created };
  }

  /**
   * Captures the tracked working-tree + staged snapshot OID using `git stash create` against a
   * temporary copy of `.git/index`, so the user's real index is never refreshed or rewritten even
   * when tracked files are stat-dirty. Returns `null` on failure (e.g. unmerged conflicts).
   */
  private async captureShadowOid(ctx: GitContext, head: string): Promise<string | null> {
    const tmpIndex = joinGitPath(ctx, `usagii-capture-${randomUUID()}.index`);
    const tmpIndexFs = fsGitPath(ctx, tmpIndex);
    const realIndexFs = fsGitPath(ctx, joinGitPath(ctx, 'index'));
    try {
      const env = { GIT_INDEX_FILE: tmpIndex };
      // Verify the runner honours `GIT_INDEX_FILE` before running `stash create` so a runner that
      // drops `env` can never refresh or mutate the user's real `.git/index`.
      const probe = await this.git(ctx.topRoute, ['rev-parse', '--git-path', 'index'], { env });
      if (
        probe.exitCode !== 0 ||
        normalizeGitPath(probe.stdout.trim()) !== normalizeGitPath(tmpIndex)
      ) {
        this.log('temporary index not honoured during capture; falling back to file blobs');
        return null;
      }
      if (existsSync(realIndexFs)) copyFileSync(realIndexFs, tmpIndexFs);
      const stash = await this.git(ctx.topRoute, ['stash', 'create'], { env });
      if (stash.exitCode === 0) return firstOid(stash.stdout) ?? head;
      if (stash.stderr.trim() === '') {
        // `git stash create` exits 1 with empty stderr when a tracked file is stat-dirty only
        // (e.g. atomic replace with identical bytes). Confirm the tracked tree is truly clean.
        const clean = await this.git(
          ctx.topRoute,
          ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'],
          { env: { ...READ_ENV, ...env } },
        );
        if (clean.exitCode === 0 && clean.stdout.length === 0) return head;
      }
      return null;
    } catch {
      return null;
    } finally {
      rmSync(tmpIndexFs, { force: true });
      rmSync(`${tmpIndexFs}.lock`, { force: true });
    }
  }

  private async captureUntracked(
    ctx: GitContext,
  ): Promise<{ readonly blobs: CheckpointBlobInput[]; readonly complete: boolean }> {
    const listed = await this.git(
      ctx.topRoute,
      ['ls-files', '--others', '--exclude-standard', '-z'],
      { env: READ_ENV },
    );
    if (listed.exitCode !== 0) return { blobs: [], complete: false };
    const paths = listed.stdout.split('\0').filter((p) => p.length > 0);
    const blobs: CheckpointBlobInput[] = [];
    let complete = true;
    let total = 0;
    for (const rel of paths) {
      if (rel.endsWith('/')) {
        // Nested repository: never snapshotted, so the capture cannot vouch for its contents.
        complete = false;
        continue;
      }
      if (blobs.length >= this.maxUntrackedFiles) {
        complete = false;
        break;
      }
      try {
        // Never follow a symlink at the final entry: a symlink to an in-worktree regular file
        // must not be captured as a regular file (it marks the capture incomplete instead).
        const abs = resolveExactContainedPath(ctx.fsTop, rel, {
          forWrite: false,
          noFollowFinal: true,
        });
        const st = lstatSync(abs);
        if (!st.isFile() || st.isSymbolicLink()) {
          complete = false;
          continue;
        }
        if (total + st.size > this.maxUntrackedBytes) {
          complete = false;
          break;
        }
        const content = new Uint8Array(readFileSync(abs));
        total += content.byteLength;
        blobs.push({
          relPath: rel,
          source: 'untracked',
          existed: true,
          sha256: sha256Hex(content),
          content,
        });
      } catch {
        complete = false;
      }
    }
    if (!complete)
      this.log('untracked capture incomplete; rewind will not delete new untracked files');
    return { blobs, complete };
  }

  /**
   * Capture-time evidence: the paths that exist but are ignored right now (`dir/` for an ignored
   * directory, whose contents are not listed). `--directory` also reports a non-ignored untracked
   * directory whose contents are all ignored (`src/` next to `src/t.log`); such an entry is dropped
   * only when its ignored descendants are listed too, so evidence is never lost. `null` when git
   * fails or the listing exceeds {@link CHECKPOINT_IGNORED_MAX_ENTRIES}.
   */
  private async captureIgnored(ctx: GitContext): Promise<string[] | null> {
    const listed = await this.git(
      ctx.topRoute,
      ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
      { env: READ_ENV },
    );
    if (listed.exitCode !== 0) return null;
    // Sorted, a directory's descendants directly follow it (they share it as a prefix).
    const entries = [...new Set(listed.stdout.split('\0').filter((p) => p.length > 0))].sort();
    if (entries.length > CHECKPOINT_IGNORED_MAX_ENTRIES) return null;
    const dirs = entries.filter((e) => e.endsWith('/'));
    if (dirs.length === 0) return entries;
    const ignoredDirs = await this.ignoredPaths(ctx, dirs);
    if (ignoredDirs === null) return null;
    return entries.filter(
      (e, i) => !e.endsWith('/') || ignoredDirs.has(e) || !(entries[i + 1]?.startsWith(e) ?? false),
    );
  }

  /** Earliest first-touch blob per path across `checkpoints` (oldest first). */
  private async earliestTouchedBlobs(
    checkpoints: readonly CheckpointRecord[],
  ): Promise<Map<string, CheckpointBlobRecord>> {
    const out = new Map<string, CheckpointBlobRecord>();
    for (const cp of checkpoints) {
      for (const blob of await this.store.listBlobs({ checkpointId: cp.checkpointId })) {
        if (blob.source === 'touched' && !out.has(blob.relPath)) out.set(blob.relPath, blob);
      }
    }
    return out;
  }

  /**
   * Writes or deletes one blob's path, recording what happened. Returns `true` when the path was
   * handled (restored, removed, or already in the target state) and `false` when skipped.
   */
  private applyBlob(
    root: string,
    blob: CheckpointBlobRecord,
    restored: Set<string>,
    removed: Set<string>,
    skipped: Record<string, string>,
  ): boolean {
    try {
      const abs = resolveExactContainedPath(root, blob.relPath, { forWrite: true });
      if (!blob.existed) {
        if (!existsSync(abs)) return true;
        if (!lstatSync(abs).isFile()) {
          skipped[blob.relPath] = 'now_a_directory';
          return false;
        }
        rmSync(abs, { force: true });
        removed.add(blob.relPath);
        return true;
      }
      if (!blob.content || (blob.sha256 && sha256Hex(blob.content) !== blob.sha256)) {
        skipped[blob.relPath] = 'missing_blob';
        return false;
      }
      if (existsSync(abs)) {
        const st = lstatSync(abs);
        if (st.isFile() && sameBytes(new Uint8Array(readFileSync(abs)), blob.content)) return true;
        if (!st.isFile()) {
          skipped[blob.relPath] = 'now_a_directory';
          return false;
        }
      }
      writeFileAtomic(abs, blob.content);
      restored.add(blob.relPath);
      return true;
    } catch (err) {
      skipped[blob.relPath] = `restore_failed: ${err instanceof Error ? err.name : 'error'}`;
      return false;
    }
  }

  /** True when `blob`'s path is already in the state its restore would produce (no write). */
  private blobAlreadyApplied(root: string, blob: CheckpointBlobRecord): boolean {
    try {
      const abs = resolveExactContainedPath(root, blob.relPath, { forWrite: true });
      if (!blob.existed) return !existsSync(abs);
      if (!blob.content || !existsSync(abs)) return false;
      return lstatSync(abs).isFile() && sameBytes(new Uint8Array(readFileSync(abs)), blob.content);
    } catch {
      return false;
    }
  }

  /**
   * Moves tracked (and post-capture untracked) files back to `target.treeOid` through a temporary
   * index, applying only planned removals and `checkout-index --force` restores. The user's index
   * is never read or written. Refuses before checkout on untracked/ignored collisions or populated
   * directories (such as submodules) at a planned file path. `dryRun` only reports what differs (no
   * checkout). A git failure before any working-tree write throws {@link TreeRestoreRefused}
   * (nothing was written); a failure during apply throws a plain error (outcome unknown).
   */
  private async restoreTree(
    ctx: GitContext,
    target: CheckpointRecord,
    captureUntracked: ReadonlySet<string>,
    options: {
      readonly dryRun?: boolean;
      /** Awaited after planning, immediately before the checkout writes (not for `dryRun`). */
      readonly beforeCheckout?: () => Promise<unknown>;
    } = {},
  ): Promise<
    | { readonly ok: true; readonly restored: string[]; readonly removed: string[] }
    | { readonly ok: false; readonly reason: string }
  > {
    const tree = target.treeOid as string;
    const tmpIndex = joinGitPath(ctx, `usagii-rewind-${randomUUID()}.index`);
    const env = { GIT_INDEX_FILE: tmpIndex };
    try {
      const plan = await this.planTreeRestore(ctx, target, captureUntracked, env).catch(
        (err: unknown) => {
          throw new TreeRestoreRefused(err instanceof Error ? err.message : 'git failed');
        },
      );
      if (options.dryRun || !plan.ok) return plan;
      await options.beforeCheckout?.();
      // Re-check planned restore paths right before checkout: an untracked file or directory
      // created at a restore path while `beforeCheckout` was awaited must not be clobbered.
      const lateConflict = await this.detectUntrackedCheckoutConflict(
        ctx,
        target,
        plan.restored,
        plan.restoredStatuses,
        captureUntracked,
        env,
      ).catch(() => 'git_failed');
      if (lateConflict) return { ok: false, reason: lateConflict };
      // Validate containment (and refuse any directory at a planned restore path that contains
      // entries not covered by `plan.removed`, such as empty subdirectories or submodule contents)
      // and load `<tree>` into the temporary index BEFORE mutating the working tree at all.
      const removedSet = new Set(plan.removed);
      const removedDirPrefixes = new Set<string>();
      for (const r of plan.removed) {
        for (let i = r.indexOf('/'); i > 0; i = r.indexOf('/', i + 1)) {
          removedDirPrefixes.add(r.slice(0, i));
        }
      }
      const hasUnremovedEntries = (dirAbs: string, dirRel: string): boolean => {
        try {
          for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
            const childRel = `${dirRel}/${entry.name}`;
            if (entry.isDirectory()) {
              // An empty subdir or submodule dir has no planned removals under it → refuse.
              if (!removedDirPrefixes.has(childRel)) return true;
              if (hasUnremovedEntries(join(dirAbs, entry.name), childRel)) return true;
            } else if (!removedSet.has(childRel)) {
              return true;
            }
          }
          return false;
        } catch {
          return true;
        }
      };
      for (const rel of plan.restored) {
        let abs: string;
        try {
          abs = resolveExactContainedPath(ctx.fsTop, rel, { forWrite: false, noFollowFinal: true });
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | null)?.code;
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            try {
              resolveExactContainedPath(ctx.fsTop, rel, { forWrite: true });
              continue;
            } catch {
              return { ok: false, reason: 'invalid_path' };
            }
          }
          return { ok: false, reason: 'invalid_path' };
        }
        const st = lstatSync(abs, { throwIfNoEntry: false });
        if (st?.isDirectory() && hasUnremovedEntries(abs, rel)) {
          return { ok: false, reason: 'untracked_conflict' };
        }
      }
      await this.mustGit(ctx.topRoute, ['read-tree', tree], env).catch((err: unknown) => {
        throw new TreeRestoreRefused(err instanceof Error ? err.message : 'git failed');
      });
      // Apply ONLY the planned paths instead of `read-tree --reset -u`: an unrelated tracked file
      // saved by an external editor while `beforeCheckout` was awaited is never overwritten.
      // Re-resolve each removal right at deletion time (never using a pre-await path string) so an
      // ancestor swapped during `read-tree` cannot redirect deletion outside the checkout.
      let mutated = false;
      for (const rel of plan.removed) {
        let abs: string;
        try {
          abs = resolveExactContainedPath(ctx.fsTop, rel, { forWrite: false, noFollowFinal: true });
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | null)?.code;
          if (code === 'ENOENT' || code === 'ENOTDIR') continue;
          if (mutated) throw new Error('invalid_path', { cause: err });
          return { ok: false, reason: 'invalid_path' };
        }
        const st = lstatSync(abs, { throwIfNoEntry: false });
        if (!st || st.isDirectory()) continue;
        rmSync(abs, { force: true });
        mutated = true;
        pruneEmptyParents(dirname(abs), ctx.fsTop);
      }
      if (plan.restored.length > 0) {
        // Clear only an EMPTY directory sitting at a planned file path right before checkout. If
        // anything fails after removals already mutated the tree, throw (instead of returning
        // `ok: false`) so `rewindToTurn` keeps `tree_pending = 1` rather than clearing progress.
        for (const rel of plan.restored) {
          let abs: string;
          try {
            abs = resolveExactContainedPath(ctx.fsTop, rel, {
              forWrite: false,
              noFollowFinal: true,
            });
          } catch (err) {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (code === 'ENOENT' || code === 'ENOTDIR') continue;
            if (mutated) throw new Error('invalid_path', { cause: err });
            return { ok: false, reason: 'invalid_path' };
          }
          const st = lstatSync(abs, { throwIfNoEntry: false });
          if (st?.isDirectory()) {
            try {
              rmdirSync(abs);
              mutated = true;
            } catch (err) {
              if (mutated) throw new Error('untracked_conflict', { cause: err });
              return { ok: false, reason: 'untracked_conflict' };
            }
          }
        }
        await this.mustGit(
          ctx.topRoute,
          ['checkout-index', '--force', '-z', '--stdin'],
          env,
          `${plan.restored.join('\0')}\0`,
        );
      }
      return { ok: true, restored: plan.restored, removed: plan.removed };
    } finally {
      rmSync(fsGitPath(ctx, tmpIndex), { force: true });
      rmSync(`${fsGitPath(ctx, tmpIndex)}.lock`, { force: true });
    }
  }

  /** The pre-checkout half of {@link restoreTree} (temporary index only; never writes files). */
  private async planTreeRestore(
    ctx: GitContext,
    target: CheckpointRecord,
    captureUntracked: ReadonlySet<string>,
    env: Readonly<Record<string, string>>,
  ): Promise<
    | {
        readonly ok: true;
        readonly restored: string[];
        readonly removed: string[];
        readonly restoredStatuses: ReadonlyMap<string, string>;
      }
    | { readonly ok: false; readonly reason: string }
  > {
    const tree = target.treeOid as string;
    const tmpIndex = env.GIT_INDEX_FILE as string;
    const probe = await this.git(ctx.topRoute, ['rev-parse', '--git-path', 'index'], { env });
    if (normalizeGitPath(probe.stdout.trim()) !== normalizeGitPath(tmpIndex)) {
      // A runner that drops `env` would otherwise operate on the real index.
      throw new Error('temporary index not honoured');
    }
    const head = firstOid(
      (await this.git(ctx.topRoute, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])).stdout,
    );
    await this.mustGit(ctx.topRoute, head ? ['read-tree', head] : ['read-tree', '--empty'], env);
    await this.mustGit(
      ctx.topRoute,
      [
        'add',
        target.untrackedComplete ? '-A' : '-u',
        '--',
        '.',
        // The legacy `TurnCheckpointStore` keeps its snapshots inside the worktree: never let
        // the restore delete them (a mixed rewind still reads them after this step).
        ...LEGACY_CHECKPOINT_STORE_EXCLUDES,
      ],
      env,
    );
    if (target.untrackedComplete && captureUntracked.size > 0) {
      await this.mustGit(
        ctx.topRoute,
        ['update-index', '--force-remove', '-z', '--stdin'],
        env,
        [...captureUntracked].join('\0'),
      );
    }
    const diff = await this.mustGit(
      ctx.topRoute,
      ['diff-index', '--cached', '--no-renames', '--name-status', '-z', tree, '--'],
      env,
    );
    const restored: string[] = [];
    const removed: string[] = [];
    const restoredStatuses = new Map<string, string>();
    const parts = diff.stdout.split('\0').filter((p) => p.length > 0);
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const status = parts[i] ?? '';
      const path = parts[i + 1] ?? '';
      // Index (current) vs tree (checkpoint): `A` exists only now → removed by the rewind.
      if (status.startsWith('A')) removed.push(path);
      else {
        restored.push(path);
        restoredStatuses.set(path, status);
      }
    }

    // A removal deletes a file no blob can bring back, so it needs capture-time proof that the
    // path was absent. Paths without it (e.g. a file that existed but was ignored at capture, whose
    // rule the turn dropped so `add -A` staged it) leave the temporary index: the checkout then
    // never touches them, and a first-touch blob, if any, restores their content afterwards.
    const keep = await this.removalsWithoutEvidence(ctx, target, removed);
    if (keep.size > 0) {
      await this.mustGit(
        ctx.topRoute,
        ['update-index', '--force-remove', '-z', '--stdin'],
        env,
        [...keep].join('\0'),
      );
    }
    const provenRemoved = removed.filter((p) => !keep.has(p));

    const conflict = await this.detectUntrackedCheckoutConflict(
      ctx,
      target,
      restored,
      restoredStatuses,
      captureUntracked,
      env,
    );
    if (conflict) return { ok: false, reason: conflict };
    return { ok: true, restored, removed: provenRemoved, restoredStatuses };
  }

  /**
   * Paths of `removed` (in the temporary index, absent from the shadow tree) the checkpoint cannot
   * prove absent at capture. With a complete capture and its ignored listing: those the listing
   * shows may have existed, ignored. Without a listing: those not tracked in the capture-time
   * `HEAD` (a tracked path missing from the shadow tree was deleted before capture). Throws when
   * git fails (the caller refuses before checkout).
   */
  private async removalsWithoutEvidence(
    ctx: GitContext,
    target: CheckpointRecord,
    removed: readonly string[],
  ): Promise<Set<string>> {
    if (removed.length === 0) return new Set();
    const listing = target.untrackedComplete
      ? await this.store.getCheckpointIgnoredPaths({ checkpointId: target.checkpointId })
      : null;
    if (listing !== null) {
      const caseInsensitive = await this.isCaseInsensitiveWorktree(ctx);
      const mayBeIgnored = ignoredAtCaptureMatcher(listing, caseInsensitive);
      return new Set(removed.filter(mayBeIgnored));
    }
    if (!target.headOid) return new Set(removed);
    const head = await this.mustGit(
      ctx.topRoute,
      ['ls-tree', '-r', '-z', '--name-only', '--full-tree', target.headOid],
      READ_ENV,
    );
    const tracked = new Set(head.stdout.split('\0').filter(Boolean));
    return new Set(removed.filter((p) => !tracked.has(p)));
  }

  /**
   * Checks whether `git read-tree --reset -u` would overwrite or delete uncaptured untracked or
   * ignored files/directories for any path in `restored` (or its ancestor segments).
   */
  private async detectUntrackedCheckoutConflict(
    ctx: GitContext,
    target: CheckpointRecord,
    restored: readonly string[],
    restoredStatuses: ReadonlyMap<string, string>,
    captureUntracked: ReadonlySet<string>,
    tmpIndexEnv: Readonly<Record<string, string>>,
  ): Promise<string | null> {
    if (restored.length === 0) return null;
    const checkedAncestors = new Set<string>();
    const isIndexed = async (relPath: string): Promise<boolean> => {
      const res = await this.git(ctx.topRoute, ['ls-files', '--error-unmatch', '--', relPath], {
        env: tmpIndexEnv,
      });
      return res.exitCode === 0;
    };

    for (const rel of restored) {
      // 1. Ancestor file colliding with a checkpoint directory path (`a/b` vs existing file `a`).
      const segments = rel.split('/');
      for (let i = 1; i < segments.length; i += 1) {
        const ancestor = segments.slice(0, i).join('/');
        if (checkedAncestors.has(ancestor)) continue;
        checkedAncestors.add(ancestor);
        let ancAbs: string;
        try {
          ancAbs = resolveExactContainedPath(ctx.fsTop, ancestor, { forWrite: false });
        } catch {
          continue;
        }
        let ancStat: ReturnType<typeof lstatSync> | null = null;
        try {
          ancStat = lstatSync(ancAbs);
        } catch {
          ancStat = null;
        }
        if (ancStat && !ancStat.isDirectory()) {
          if (!(await isIndexed(ancestor)) && !captureUntracked.has(ancestor)) {
            return 'untracked_conflict';
          }
        }
      }

      // 2. Existing path colliding with a checkpoint file (`collision` file vs `collision/` dir,
      //    or uncaptured untracked/ignored file where checkpoint has a tracked file).
      let abs: string;
      try {
        abs = resolveExactContainedPath(ctx.fsTop, rel, { forWrite: false });
      } catch {
        continue;
      }
      let st: ReturnType<typeof lstatSync> | null = null;
      try {
        st = lstatSync(abs);
      } catch {
        st = null;
      }
      if (!st) continue;

      if (st.isDirectory()) {
        if (!target.untrackedComplete) return 'untracked_conflict';
        // Against the temporary index (no `--exclude-standard`), `--others` lists every file under
        // `rel` not staged during planning — both ignored files and untracked files created while
        // `beforeCheckout` was awaited. Any of them would be deleted by `read-tree --reset -u`.
        const unindexedUnderDir = await this.git(
          ctx.topRoute,
          ['ls-files', '--others', '-z', '--', rel],
          { env: tmpIndexEnv },
        );
        if (unindexedUnderDir.exitCode !== 0 || unindexedUnderDir.stdout.length > 0) {
          return 'untracked_conflict';
        }
      } else {
        const status = restoredStatuses.get(rel) ?? '';
        // `D` in diff-index means `rel` is NOT in the temporary index (untracked when
        // `!untrackedComplete`, or ignored, or removed because it was in `captureUntracked`).
        if (status.startsWith('D') && !captureUntracked.has(rel)) {
          return 'untracked_conflict';
        }
      }
    }
    return null;
  }

  /**
   * Subset of `paths` matched by ignore rules (`git check-ignore --no-index`, so tracked paths are
   * judged by the rules too); `null` when git fails, so callers fail closed.
   */
  private async ignoredPaths(
    ctx: GitContext,
    paths: readonly string[],
  ): Promise<Set<string> | null> {
    if (paths.length === 0) return new Set();
    const res = await this.git(ctx.topRoute, ['check-ignore', '--no-index', '-z', '--stdin'], {
      env: READ_ENV,
      stdin: `${paths.join('\0')}\0`,
    });
    // Exit 1 means "none ignored"; anything other than 0/1 is an error.
    if (res.exitCode !== 0 && res.exitCode !== 1) return null;
    return new Set(res.stdout.split('\0').filter(Boolean));
  }

  /**
   * True when a Git checkpoint's tree restore covers `rel` without a blob: tracked in the shadow
   * commit, or (complete untracked capture) a path the capture-time ignored listing shows was not
   * ignored-and-present and that is not ignored now, so the restore deletes it or puts back its
   * untracked blob. Capture-time state comes from the recorded listing, never from current ignore
   * rules alone (a turn may have dropped the rule of a pre-existing ignored file).
   */
  private async coveredBySnapshot(
    record: CheckpointRecord,
    rel: string,
    strict = false,
  ): Promise<boolean> {
    if (record.kind !== 'git' || !record.treeOid) return false;
    // `strict`: a probe that could not run is not a "not covered" answer.
    const unknown = (): boolean => {
      if (strict) throw new Error('checkpoint coverage probe failed');
      return false;
    };
    const ctx = await this.gitContext(record.worktreeRoot);
    if (!ctx) return unknown();
    const inTree = await this.pathsInTree(ctx, record.treeOid, [rel]);
    if (inTree === null) return unknown();
    if (inTree.has(rel)) return true;
    if (!record.untrackedComplete) return false;
    const listing = await this.store.getCheckpointIgnoredPaths({
      checkpointId: record.checkpointId,
    });
    if (listing === null) return false;
    const caseInsensitive = await this.isCaseInsensitiveWorktree(ctx);
    if (ignoredAtCaptureMatcher(listing, caseInsensitive)(rel)) return false;
    const ignored = await this.ignoredPaths(ctx, [rel]);
    if (ignored === null) return unknown();
    return !ignored.has(rel);
  }

  /**
   * The `existed` first-touch blobs among `blobs` (default: the target's own) whose path the
   * target's capture proves absent, turned into removal blobs (`existed: false`): not captured
   * untracked, not ignored-and-present per the recorded listing, and absent from the shadow tree
   * (compared case-insensitively, so a tracked file whose case differs on disk is never taken as
   * absent). `[]` without a listing; `null` when git fails.
   */
  private async absentAtCaptureTargetBlobs(
    target: CheckpointRecord,
    targetBlobs: readonly CheckpointBlobRecord[],
    blobs: readonly CheckpointBlobRecord[] = targetBlobs,
  ): Promise<CheckpointBlobRecord[] | null> {
    const listing = await this.store.getCheckpointIgnoredPaths({
      checkpointId: target.checkpointId,
    });
    if (listing === null || !target.treeOid) return [];
    const untracked = new Set(
      targetBlobs.filter((b) => b.source === 'untracked').map((b) => b.relPath),
    );
    const touchedExisted = blobs.filter(
      (b) => b.source === 'touched' && b.existed && !untracked.has(b.relPath),
    );
    if (touchedExisted.length === 0) return [];
    const ctx = await this.gitContext(target.worktreeRoot);
    if (!ctx) return null;
    const caseInsensitive = await this.isCaseInsensitiveWorktree(ctx);
    const mayBeIgnored = ignoredAtCaptureMatcher(listing, caseInsensitive);
    const candidates = touchedExisted.filter((b) => !mayBeIgnored(b.relPath));
    if (candidates.length === 0) return [];
    const absent = await this.pathsAbsentFromTree(
      ctx,
      target.treeOid,
      candidates.map((b) => b.relPath),
    );
    if (absent === null) return null;
    return candidates
      .filter((b) => absent.has(b.relPath))
      .map((b) => ({ ...b, existed: false, sha256: null, content: null, byteLength: null }));
  }

  /**
   * Subset of `paths` absent from `tree` (exact match on case-sensitive checkouts; case-folded on
   * case-insensitive checkouts so a tracked file whose case differs on disk is never taken as
   * absent); `null` when git fails.
   */
  private async pathsAbsentFromTree(
    ctx: GitContext,
    tree: string,
    paths: readonly string[],
  ): Promise<Set<string> | null> {
    const exact = await this.pathsInTree(ctx, tree, paths);
    if (exact === null) return null;
    const rest = paths.filter((p) => !exact.has(p));
    if (rest.length === 0) return new Set();
    if (!(await this.isCaseInsensitiveWorktree(ctx))) return new Set(rest);
    const all = await this.git(
      ctx.topRoute,
      ['ls-tree', '-r', '-z', '--name-only', '--full-tree', tree],
      {
        env: READ_ENV,
      },
    );
    if (all.exitCode !== 0) return null;
    const lower = new Set(
      all.stdout
        .split('\0')
        .filter(Boolean)
        .map((p) => p.toLowerCase()),
    );
    return new Set(rest.filter((p) => !lower.has(p.toLowerCase())));
  }

  /**
   * True when the checkout's filesystem may alias paths differing only by case. Native Windows
   * drive and UNC roots are always treated as case-insensitive even if `core.ignorecase` is
   * `false`; POSIX/WSL roots follow `core.ignorecase` (defaulting to case-insensitive on macOS and
   * case-sensitive on other POSIX/WSL roots when unset, and conservatively case-insensitive on Git
   * errors). Cached per `ctx.fsTop` for this process.
   */
  private async isCaseInsensitiveWorktree(ctx: GitContext): Promise<boolean> {
    const cached = this.caseInsensitiveCache.get(ctx.fsTop);
    if (cached !== undefined) return cached;
    let kind: ReturnType<typeof classifyPath>['kind'];
    try {
      kind = classifyPath(ctx.fsTop).kind;
    } catch {
      return true;
    }
    if (kind === 'windows' || kind === 'unc') {
      this.caseInsensitiveCache.set(ctx.fsTop, true);
      return true;
    }
    const res = await this.git(ctx.topRoute, ['config', '--bool', '--get', 'core.ignorecase'], {
      env: READ_ENV,
    }).catch(() => null);
    if (!res) return true;
    let insensitive: boolean;
    if (res.exitCode === 0) {
      insensitive = res.stdout.trim() === 'true';
    } else if (res.exitCode === 1) {
      insensitive = kind === 'posix' && process.platform === 'darwin';
    } else {
      return true;
    }
    this.caseInsensitiveCache.set(ctx.fsTop, insensitive);
    return insensitive;
  }

  private async pathsInTree(
    ctx: GitContext,
    tree: string,
    paths: readonly string[],
  ): Promise<Set<string> | null> {
    if (paths.length === 0) return new Set();
    const res = await this.git(
      ctx.topRoute,
      ['ls-tree', '-r', '-z', '--name-only', '--full-tree', tree, '--', ...paths],
      { env: READ_ENV },
    );
    if (res.exitCode !== 0) return null;
    return new Set(res.stdout.split('\0').filter(Boolean));
  }

  /** File content before the turn, or `null` when the file did not exist then. */
  private async preTurnContent(record: CheckpointRecord, rel: string): Promise<string | null> {
    const blobs = await this.store.listBlobs({ checkpointId: record.checkpointId });
    const blob = blobs.find((b) => b.relPath === rel);
    if (record.kind === 'git' && record.treeOid) {
      const ctx = await this.gitContext(record.worktreeRoot);
      if (ctx) {
        const shown = await this.git(
          ctx.topRoute,
          ['cat-file', 'blob', `${record.treeOid}:${rel}`],
          {
            env: READ_ENV,
          },
        );
        if (shown.exitCode === 0) return shown.stdout;
      }
      if (blob?.source === 'touched' && blob.existed && record.untrackedComplete) {
        // Same evidence as a full rewind: a first-touch blob of a path the capture proves absent
        // holds content created during the turn (e.g. terminal output), not pre-turn source. A
        // pre-existing ignored file is kept. Unverifiable (git failed) counts as absent: refuse.
        const absent = await this.absentAtCaptureTargetBlobs(record, blobs);
        if (absent === null || absent.some((b) => b.relPath === rel)) return null;
      }
    }
    if (blob?.existed && blob.content) return new TextDecoder().decode(blob.content);
    return null;
  }

  private async gitContext(root: string, distro?: string): Promise<GitContext | null> {
    let route: GitRoute;
    try {
      route = this.resolveRoute(root, distro);
    } catch {
      return null;
    }
    const res = await this.git(route, ['rev-parse', '--show-toplevel', '--absolute-git-dir'], {
      env: READ_ENV,
    }).catch(() => null);
    if (res?.exitCode !== 0) return null;
    const [gitTop, gitDir] = res.stdout.split(/\r?\n/).map((l) => l.trim());
    if (!gitTop || !gitDir) return null;
    const bin = route.command[0] ?? 'git';
    const topRoute: GitRoute = { ...route, command: [bin, '-C', gitTop] };
    const fsTop =
      route.env === 'wsl' ? toWslUnc(route.distro, gitTop) : safeRealpath(normalize(gitTop));
    return { route, topRoute, gitTop, fsTop, gitDir };
  }

  private git(
    route: GitRoute,
    args: readonly string[],
    options: { readonly env?: Readonly<Record<string, string>>; readonly stdin?: string } = {},
  ) {
    return this.execGit(gitArgv(route, args, options.env), {
      timeoutMs: MUTATING_GIT_TIMEOUT_MS,
      ...(route.env === 'windows' && options.env ? { env: options.env } : {}),
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
    });
  }

  private async mustGit(
    route: GitRoute,
    args: readonly string[],
    env: Readonly<Record<string, string>>,
    stdin?: string,
  ) {
    const res = await this.git(route, args, { env, ...(stdin !== undefined ? { stdin } : {}) });
    if (res.exitCode !== 0) throw new Error(`git ${args[0] ?? ''} failed`);
    return res;
  }
}

/**
 * Predicate over a capture-time ignored listing (`CheckpointStore.getCheckpointIgnoredPaths`):
 * `true` when `rel` may have existed, ignored, at capture — listed itself, inside a listed ignored
 * directory, or a directory that held listed entries. Folds case only when `caseInsensitive` is
 * true, so case-sensitive checkouts keep case-distinct paths separate.
 */
function ignoredAtCaptureMatcher(
  listing: readonly string[],
  caseInsensitive: boolean,
): (rel: string) => boolean {
  const norm = (s: string): string => (caseInsensitive ? s.toLowerCase() : s);
  const entries = new Set<string>();
  const dirEntries = new Set<string>();
  const ancestors = new Set<string>();
  for (const raw of listing) {
    const isDir = raw.endsWith('/');
    const entry = norm(isDir ? raw.slice(0, -1) : raw);
    if (!entry) continue;
    entries.add(entry);
    if (isDir) dirEntries.add(entry);
    for (let i = entry.indexOf('/'); i > 0; i = entry.indexOf('/', i + 1)) {
      ancestors.add(entry.slice(0, i));
    }
  }
  return (rel) => {
    const want = norm(rel);
    if (entries.has(want) || ancestors.has(want)) return true;
    for (let i = want.indexOf('/'); i > 0; i = want.indexOf('/', i + 1)) {
      if (dirEntries.has(want.slice(0, i))) return true;
    }
    return false;
  };
}

function cacheKey(threadId: string, turnId: string): string {
  return `${threadId}\u0000${turnId}`;
}

/** Pathspecs keeping `.usagii/checkpoints` / `.uraura/checkpoints` (any depth) out of a restore. */
const LEGACY_CHECKPOINT_STORE_EXCLUDES = [
  ':(exclude,glob)**/.usagii/checkpoints/**',
  ':(exclude,glob)**/.uraura/checkpoints/**',
] as const;

/** Same canonical root (`canonicalWorktreeKey`), so `\\?\C:\repo` and `C:\repo` agree. */
function sameWorktreeRoot(a: string, b: string): boolean {
  return canonicalWorktreeKey(a) === canonicalWorktreeKey(b);
}

/**
 * Exact-path containment check for Git-reported relative paths: unlike `resolveContainedPath`,
 * never trims trailing whitespace so POSIX/WSL filenames like `notes.txt ` are preserved verbatim.
 * Rejects control characters, NTFS ADS, traversal, symlink escapes, and paths that native Windows
 * NTFS cannot represent faithfully (trailing space or dot in a segment).
 */
function resolveExactContainedPath(
  worktreeRoot: string,
  relPath: string,
  options: { readonly forWrite: boolean; readonly noFollowFinal?: boolean },
): string {
  if (!relPath || relPath.includes('\0')) {
    throw new Error('invalid_path');
  }
  if (relPath.startsWith('/') || relPath.startsWith('\\') || /^[A-Za-z]:/.test(relPath)) {
    throw new Error('invalid_path');
  }
  const rootClass = classifyPath(worktreeRoot);
  if (rootClass.kind === 'unc') throw new Error('invalid_path');
  if (rootClass.kind !== 'posix' && relPath.includes('\\')) {
    // Git paths are `/`-separated; a literal `\` is a filename character that Windows (native or
    // through the WSL UNC share) would read as a separator, aliasing another path.
    throw new Error('unrepresentable_path');
  }
  // POSIX roots split on `/` only, preserving a literal `\` inside a filename.
  const segments = relPath.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..' || s.includes(':'))) {
    throw new Error('invalid_path');
  }
  if (rootClass.kind === 'windows' && segments.some((s) => /[. ]$/.test(s))) {
    // Native Windows NTFS strips trailing spaces/dots; refuse rather than aliasing another file.
    throw new Error('unrepresentable_path');
  }
  const isWinStyle = rootClass.kind === 'windows' || rootClass.kind === 'wsl';
  const rootReal = realpathSync.native(worktreeRoot);
  const lexicalTarget = resolve(rootReal, ...segments);
  const isInside = (candidate: string): boolean => {
    const rel = isWinStyle ? win32.relative(rootReal, candidate) : relative(rootReal, candidate);
    if (rel === '') return true;
    if (isWinStyle ? win32.isAbsolute(rel) : isAbsolute(rel)) return false;
    return rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../');
  };
  if (!isInside(lexicalTarget)) throw new Error('invalid_path');

  let targetReal: string;
  if (options.forWrite) {
    const missing: string[] = [];
    let cursor = lexicalTarget;
    while (!existsSync(cursor)) {
      const parent = dirname(cursor);
      if (parent === cursor) throw new Error('invalid_path');
      // Host basename: on POSIX a literal `\` (even a leading one) is part of the name.
      missing.unshift(basename(cursor));
      cursor = parent;
    }
    if (missing.length === 0) {
      // Never write through a symlink at the final entry: a restore would land on whatever file
      // it points to (even one inside the worktree) while reporting the captured path restored.
      const entry = resolve(realpathSync.native(dirname(lexicalTarget)), basename(lexicalTarget));
      if (lstatSync(entry).isSymbolicLink()) throw new Error('symlink_entry');
      targetReal = entry;
    } else {
      targetReal = resolve(realpathSync.native(cursor), ...missing);
    }
  } else if (options.noFollowFinal) {
    // Resolve the parent chain (catches symlinked ancestor directories escaping the root) without
    // following a symlink at the final entry, so the caller can inspect the entry itself via lstat.
    const parentReal = realpathSync.native(dirname(lexicalTarget));
    if (!isInside(parentReal)) throw new Error('invalid_path');
    targetReal = resolve(parentReal, basename(lexicalTarget));
  } else {
    targetReal = realpathSync.native(lexicalTarget);
  }
  if (!isInside(targetReal)) throw new Error('invalid_path');
  return targetReal;
}

/** Removes empty directories from `startDir` upward, stopping strictly inside `rootDir`. */
function pruneEmptyParents(startDir: string, rootDir: string): void {
  const rootKey = canonicalWorktreeKey(rootDir);
  let cursor = startDir;
  while (cursor && canonicalWorktreeKey(cursor) !== rootKey) {
    try {
      rmdirSync(cursor);
    } catch {
      break;
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

/** A tree restore that failed before its checkout, so it wrote nothing. */
class TreeRestoreRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TreeRestoreRefused';
  }
}

/** Most paths a `rewind_attempt_reset` result lists as possibly partly restored. */
export const REWIND_RESET_MAX_FILES = 200;

/** Sorted, de-duplicated, capped paths of a reset attempt (completed or pending). */
export function rewindResetPaths(...lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat())].sort().slice(0, REWIND_RESET_MAX_FILES);
}

function refused(reason: string): CheckpointRewindResult {
  return {
    rewound: false,
    restoredFiles: [],
    removedFiles: [],
    skippedFiles: [],
    skippedReasons: { _: reason },
    refusal: reason,
    rewoundTurnIds: [],
  };
}

/** The single outermost match (nested same-name nodes collapse to their container). */
const symbolHasOffsets = (s: SymbolRange): boolean =>
  s.startIndex !== undefined && s.endIndex !== undefined;

/** True when `outer` strictly encloses `inner` (byte offsets when both have them, else lines). */
function symbolContains(outer: SymbolRange, inner: SymbolRange): boolean {
  if (symbolHasOffsets(outer) && symbolHasOffsets(inner)) {
    const os = outer.startIndex as number;
    const oe = outer.endIndex as number;
    const is = inner.startIndex as number;
    const ie = inner.endIndex as number;
    return os <= is && oe >= ie && (os < is || oe > ie);
  }
  return (
    outer.startLine <= inner.startLine &&
    outer.endLine >= inner.endLine &&
    (outer.startLine < inner.startLine || outer.endLine > inner.endLine)
  );
}

function outermostUnique(matches: readonly SymbolRange[]): SymbolRange | null | 'ambiguous' {
  const hasOffsets = symbolHasOffsets;
  const contains = symbolContains;
  const sameSpan = (a: SymbolRange, b: SymbolRange): boolean => {
    if (hasOffsets(a) && hasOffsets(b)) {
      return a.startIndex === b.startIndex && a.endIndex === b.endIndex;
    }
    return a.startLine === b.startLine && a.endLine === b.endLine;
  };
  const outer = matches.filter((m) => !matches.some((o) => o !== m && contains(o, m)));
  const unique = outer.filter((m, i) => outer.findIndex((o) => sameSpan(o, m)) === i);
  if (unique.length > 1) return 'ambiguous';
  return unique[0] ?? null;
}

/** argv for `args` on `route`; WSL env rides inside the distro as `env K=V git …`. */
function gitArgv(
  route: GitRoute,
  args: readonly string[],
  env?: Readonly<Record<string, string>>,
): string[] {
  if (route.env === 'wsl') {
    const prefix = env ? ['env', ...Object.entries(env).map(([k, v]) => `${k}=${v}`)] : [];
    return ['wsl.exe', ...buildDistroArgv(route.distro, [...prefix, ...route.command, ...args])];
  }
  return [...route.command, ...args];
}

function joinGitPath(ctx: GitContext, name: string): string {
  return ctx.route.env === 'wsl'
    ? `${ctx.gitDir.replace(/\/+$/, '')}/${name}`
    : join(ctx.gitDir, name);
}

function fsGitPath(ctx: GitContext, gitPath: string): string {
  return ctx.route.env === 'wsl' ? toWslUnc(ctx.route.distro, gitPath) : normalize(gitPath);
}

function normalizeGitPath(p: string): string {
  return p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

function safeRealpath(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    return target;
  }
}

function safeRealpathOrAncestor(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    const missing: string[] = [];
    let cursor = target;
    while (!existsSync(cursor)) {
      const parent = dirname(cursor);
      if (parent === cursor) return target;
      missing.unshift(basename(cursor));
      cursor = parent;
    }
    try {
      const base = realpathSync.native(cursor);
      return missing.length === 0 ? base : resolve(base, ...missing);
    } catch {
      return target;
    }
  }
}

function writeFileAtomic(target: string, data: string | Uint8Array): void {
  const dir = dirname(target);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${target}.usagii-${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, data);
  try {
    // `renameSync` over an existing file is atomic on POSIX and replaces on Windows (NTFS).
    renameSync(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}
