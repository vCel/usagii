import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep, win32 } from 'node:path';
import { CHECKPOINT_REF_PREFIX, type CheckpointKind, gitRelativePathSchema } from '@usagii/shared';
import { resolveContainedPath } from '../acp/worktree-broker';
import { extractFileOutline, type SymbolRange } from '../context/ast-ledger';
import type {
  AsyncCheckpointStore,
  CheckpointBlobInput,
  CheckpointBlobRecord,
  CheckpointRecord,
} from '../db/checkpoint-store';
import { buildDistroArgv } from '../wsl/cli';
import { classifyPath, toWslUnc } from '../wsl/paths';
import { applyLineEnding, detectLineEnding } from './line-endings';
import { defaultGitExec, type GitExecFn, MUTATING_GIT_TIMEOUT_MS } from './service';
import { type GitRoute, resolveGit } from './which-git';
import { isValidBranchName } from './worktree-manager';

/** Above this many untracked, non-ignored files the capture keeps what fits and stops deleting new files on rewind. */
export const CHECKPOINT_UNTRACKED_MAX_FILES = 5_000;
/** Above this many untracked bytes (total) the capture is likewise marked incomplete. */
export const CHECKPOINT_UNTRACKED_MAX_BYTES = 50 * 1024 * 1024;
/** First-touch blobs larger than this are not stored (the rewind reports them as skipped). */
export const CHECKPOINT_TOUCHED_MAX_BYTES = 16 * 1024 * 1024;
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
  /** The target turn and every later, not-yet-rewound checkpointed turn, oldest first. */
  readonly rewoundTurnIds: readonly string[];
}

export type SymbolRewindFailure =
  | 'no_checkpoint'
  | 'invalid_path'
  | 'file_missing'
  | 'file_changed'
  | 'unsupported_span'
  | 'symbol_not_in_checkpoint'
  | 'symbol_not_found'
  | 'symbol_ambiguous';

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

function firstOid(stdout: string): string | null {
  const line = stdout.trim().split(/\r?\n/)[0]?.trim() ?? '';
  return OID.test(line) ? line : null;
}

function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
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
export function checkpointRefName(threadId: string, turnId: string): string {
  return `${CHECKPOINT_REF_PREFIX}/${refSegment(threadId)}/${refSegment(turnId)}`;
}

function toPosixRel(p: string): string {
  return p.split(sep).join('/').replaceAll('\\', '/');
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
  'env',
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
    const bin = (tokens[0] ?? '')
      .replace(/^.*[\\/]/, '')
      .replace(/\.exe$/i, '')
      .toLowerCase();
    if (!bin) return true;
    if (bin === 'tee' || bin === 'sed' || bin === 'xargs') return true;
    if (bin === 'git') {
      if (!isReadOnlyGitTokens(tokens)) return true;
      continue;
    }
    if (bin === 'find') {
      if (tokens.some((t) => /^-(delete|exec|execdir|ok|okdir|fprint)/.test(t))) return true;
      continue;
    }
    if (!READ_ONLY_COMMANDS.has(bin)) return true;
  }
  return false;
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
 *   rewind then never deletes untracked files.
 * - Non-Git roots (or an unborn `HEAD`): `kind = 'blobs'`, first-touch pre-edit file blobs only
 *   (`capturePreEdit`); terminal side effects there cannot be undone.
 * - `rewindToTurn` restores through a temporary `GIT_INDEX_FILE` (`read-tree HEAD` → `add -A|-u`
 *   → drop capture-time untracked paths → `read-tree --reset -u <checkpoint>`), so only paths that
 *   differ are rewritten and the real index is untouched; then capture-time untracked blobs and
 *   first-touch blobs of ignored paths are restored. Every path is re-contained under the root.
 *   The target and all later checkpoints are marked rewound (`checkpoint_rewound` event); an
 *   already-rewound checkpoint is refused.
 * - `rewindSymbol` splices exactly one tree-sitter node (function / class / method / component
 *   binding, matched by name and kind) from the pre-turn content into the current file, keeping
 *   every sibling edit and the file's current line endings; ambiguity or absence refuses and
 *   writes nothing.
 * - Every git call is argv-only through `GitExecFn` (`git.exe` or `wsl.exe -d <distro> --exec`);
 *   WSL env (`GIT_INDEX_FILE`) is passed with `env K=V` inside the distro.
 * @consumers `DurableChatService` (pre-mutation hooks, `turn.rewind`, `checkpoint.list`),
 *   Subagent `isolated-worktree` runs, Multi-Run + Fusion, Chat-Linked Git Blame,
 *   `packages/engine/test/checkpoints-worktrees.test.ts`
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
  /** Tracks completed tree/blob work for partial rewinds so retries skip already-restored paths. */
  private readonly partialProgress = new Map<
    string,
    { treeRestored: boolean; readonly completedBlobs: Set<string> }
  >();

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

  /** Blobs stored for `checkpointId` (used when merging shadow and legacy rewind coverage). */
  listCheckpointBlobs(checkpointId: string): Promise<CheckpointBlobRecord[]> {
    return this.store.listBlobs({ checkpointId });
  }

  /**
   * Takes the turn's single shadow snapshot if it does not exist yet; concurrent and repeated
   * calls share one capture. Never throws: a failed capture is logged and returns `null` so the
   * mutation still proceeds.
   */
  ensureCheckpoint(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly distro?: string;
  }): Promise<CheckpointRecord | null> {
    const key = cacheKey(input.threadId, input.turnId);
    const cached = this.resolved.get(key);
    if (cached) return Promise.resolve(cached);
    const pending = this.inFlight.get(key);
    if (pending) return pending;
    const run = this.captureOnce(input)
      .catch((err: unknown) => {
        this.log(`capture failed (${err instanceof Error ? err.name : 'error'})`);
        return null;
      })
      .then((record) => {
        this.inFlight.delete(key);
        if (record) this.remember(key, record);
        return record;
      });
    this.inFlight.set(key, run);
    return run;
  }

  /**
   * First-touch pre-edit bytes of one file about to be written (ensures the checkpoint first).
   * Git roots keep these for ignored paths; non-Git roots rely on them entirely.
   */
  async capturePreEdit(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly distro?: string;
    /** Absolute (already contained) path about to be written. */
    readonly filePath: string;
  }): Promise<CheckpointRecord | null> {
    const record = await this.ensureCheckpoint(input);
    if (!record) return null;
    const rel = toPosixRel(relative(record.worktreeRoot, input.filePath));
    if (!rel || rel.startsWith('../') || rel === '..' || isAbsolute(rel)) return record;
    if (await this.store.hasBlob({ checkpointId: record.checkpointId, relPath: rel }))
      return record;
    let st: ReturnType<typeof lstatSync> | null;
    try {
      st = lstatSync(input.filePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        st = null;
      } else {
        this.log(`pre-edit stat failed (${code ?? 'error'})`);
        return null;
      }
    }
    let blob: CheckpointBlobInput;
    if (st === null) {
      blob = { relPath: rel, source: 'touched', existed: false, sha256: null, content: null };
    } else {
      if (!st.isFile() || st.size > CHECKPOINT_TOUCHED_MAX_BYTES) return record;
      let content: Uint8Array;
      try {
        content = new Uint8Array(readFileSync(input.filePath));
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        this.log(`pre-edit read failed (${code ?? 'error'})`);
        return null;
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
    return record;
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
   * Partial restores stay retryable without re-overwriting already completed paths.
   */
  async rewindToTurn(threadId: string, turnId: string): Promise<CheckpointRewindResult> {
    const target = await this.store.getCheckpoint({ threadId, turnId });
    if (!target) return refused('no_checkpoint');
    if (target.rewoundAt !== null) return refused('already_rewound');
    const all = await this.store.listCheckpoints({ threadId });
    const startIdx = all.findIndex((c) => c.checkpointId === target.checkpointId);
    const downstream = all
      .slice(startIdx)
      .filter((c) => c.rewoundAt === null && sameWorktreeRoot(c.worktreeRoot, target.worktreeRoot));
    const touched = await this.earliestTouchedBlobs(downstream);

    const progress = this.partialProgress.get(target.checkpointId) ?? {
      treeRestored: false,
      completedBlobs: new Set<string>(),
    };

    const restored = new Set<string>();
    const removed = new Set<string>();
    const skippedReasons: Record<string, string> = {};

    if (target.kind === 'git' && target.treeOid) {
      const ctx = await this.gitContext(target.worktreeRoot);
      if (!ctx) return refused('not_a_git_repo');
      const untracked = (await this.store.listBlobs({ checkpointId: target.checkpointId })).filter(
        (b) => b.source === 'untracked',
      );
      const untrackedPaths = new Set(untracked.map((b) => b.relPath));
      const ignoredCandidates = [...touched.values()].filter((b) => !untrackedPaths.has(b.relPath));
      const inTree = await this.pathsInTree(
        ctx,
        target.treeOid,
        ignoredCandidates.map((b) => b.relPath),
      );
      if (inTree === null) return refused('git_failed');

      if (!progress.treeRestored) {
        const changes = await this.restoreTree(ctx, target, untrackedPaths);
        if (!changes.ok) return refused(changes.reason);
        progress.treeRestored = true;
        for (const p of changes.restored) restored.add(p);
        for (const p of changes.removed) removed.add(p);
      }
      for (const blob of untracked) {
        if (progress.completedBlobs.has(blob.relPath)) continue;
        if (this.applyBlob(target.worktreeRoot, blob, restored, removed, skippedReasons)) {
          progress.completedBlobs.add(blob.relPath);
        }
      }
      for (const blob of ignoredCandidates) {
        if (inTree.has(blob.relPath)) continue;
        if (progress.completedBlobs.has(blob.relPath)) continue;
        if (this.applyBlob(target.worktreeRoot, blob, restored, removed, skippedReasons)) {
          progress.completedBlobs.add(blob.relPath);
        }
      }
    } else {
      for (const blob of touched.values()) {
        if (progress.completedBlobs.has(blob.relPath)) continue;
        if (this.applyBlob(target.worktreeRoot, blob, restored, removed, skippedReasons)) {
          progress.completedBlobs.add(blob.relPath);
        }
      }
    }

    const skippedFiles = Object.keys(skippedReasons).sort();
    if (skippedFiles.length > 0) {
      this.partialProgress.set(target.checkpointId, progress);
      return {
        rewound: false,
        restoredFiles: [...restored].sort(),
        removedFiles: [...removed].sort(),
        skippedFiles,
        skippedReasons,
        rewoundTurnIds: [],
      };
    }

    this.partialProgress.delete(target.checkpointId);
    const rewoundTurnIds = downstream.map((c) => c.turnId);
    await this.store.markRewound({
      checkpointIds: downstream.map((c) => c.checkpointId),
      rewoundByTurnId: turnId,
    });
    for (const c of downstream) this.resolved.delete(cacheKey(threadId, c.turnId));
    const result: CheckpointRewindResult = {
      rewound: true,
      restoredFiles: [...restored].sort(),
      removedFiles: [...removed].sort(),
      skippedFiles,
      skippedReasons,
      rewoundTurnIds,
    };
    await this.emit({
      kind: 'checkpoint_rewound',
      threadId,
      turnId,
      mode: 'turn',
      rewoundTurnIds,
      restoredCount: result.restoredFiles.length,
      removedCount: result.removedFiles.length,
    });
    return result;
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
    options: { readonly kind?: string } = {},
  ): Promise<SymbolRewindResult> {
    const record = await this.store.getCheckpoint({ threadId, turnId });
    if (!record) return { reverted: false, reason: 'no_checkpoint' };
    const rel = toPosixRel(filePath);
    if (!gitRelativePathSchema.safeParse(rel).success) {
      return { reverted: false, reason: 'invalid_path' };
    }
    let absPath: string;
    try {
      absPath = resolveContainedPath(record.worktreeRoot, rel, { forWrite: true });
    } catch {
      return { reverted: false, reason: 'invalid_path' };
    }
    if (!existsSync(absPath)) return { reverted: false, reason: 'file_missing' };
    const current = readFileSync(absPath, 'utf8');
    const before = await this.preTurnContent(record, rel);
    if (before === null) return { reverted: false, reason: 'symbol_not_in_checkpoint' };

    const pick = (symbols: SymbolRange[]): SymbolRange[] =>
      symbols.filter((s) => s.name === symbolName && (!options.kind || s.kind === options.kind));
    const [oldMatches, newMatches] = await Promise.all([
      extractFileOutline(rel, before, { includeFunctionBindings: true }).then(pick),
      extractFileOutline(rel, current, { includeFunctionBindings: true }).then(pick),
    ]);
    const oldNode = outermostUnique(oldMatches);
    const newNode = outermostUnique(newMatches);
    if (oldNode === 'ambiguous' || newNode === 'ambiguous') {
      return { reverted: false, reason: 'symbol_ambiguous' };
    }
    if (!oldNode) return { reverted: false, reason: 'symbol_not_in_checkpoint' };
    if (!newNode) return { reverted: false, reason: 'symbol_not_found' };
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
      // Revalidate immediately before write so concurrent editor saves are never clobbered.
      if (!existsSync(absPath)) return { reverted: false, reason: 'file_missing' };
      if (readFileSync(absPath, 'utf8') !== current) {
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
  }): Promise<CheckpointRecord | null> {
    const existing = await this.store.getCheckpoint(input);
    if (existing) return existing;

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

    if (ctx && head) {
      const stash = await this.git(ctx.topRoute, ['stash', 'create']);
      let shadow: string | null = null;
      if (stash.exitCode === 0) {
        shadow = firstOid(stash.stdout) ?? head;
      } else if (stash.stderr.trim() === '') {
        // `git stash create` exits 1 with empty stderr when a tracked file is stat-dirty only
        // (e.g. atomic replace with identical bytes). Confirm the tracked tree is truly clean.
        const clean = await this.git(
          ctx.topRoute,
          ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'],
          { env: READ_ENV },
        );
        if (clean.exitCode === 0 && clean.stdout.length === 0) {
          shadow = head;
        }
      }
      if (!shadow) {
        // Non-zero exit with tracked/unmerged changes (e.g. merge conflicts): never pin HEAD.
        this.log('git stash create failed; falling back to file blobs');
      } else {
        const ref = checkpointRefName(input.threadId, input.turnId);
        const pinned =
          isValidBranchName(ref) &&
          (await this.git(ctx.topRoute, ['update-ref', ref, shadow])).exitCode === 0;
        if (pinned) {
          kind = 'git';
          root = ctx.fsTop;
          gitRef = ref;
          treeOid = shadow;
          const captured = await this.captureUntracked(ctx);
          blobs = captured.blobs;
          untrackedComplete = captured.complete;
        } else {
          this.log('update-ref failed; falling back to file blobs');
        }
      }
    }

    const { record, created } = await this.store.insertCheckpoint({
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
    });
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
    return record;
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
        const abs = resolveExactContainedPath(ctx.fsTop, rel, { forWrite: false });
        const st = lstatSync(abs);
        if (!st.isFile()) {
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

  /**
   * Moves tracked (and post-capture untracked) files back to `target.treeOid` through a temporary
   * index, rewriting only paths that differ. The user's index is never read or written. Refuses
   * before checkout if `read-tree --reset -u` would overwrite or delete uncaptured untracked or
   * ignored files/directories.
   */
  private async restoreTree(
    ctx: GitContext,
    target: CheckpointRecord,
    captureUntracked: ReadonlySet<string>,
  ): Promise<
    | { readonly ok: true; readonly restored: string[]; readonly removed: string[] }
    | { readonly ok: false; readonly reason: string }
  > {
    const tree = target.treeOid as string;
    const tmpIndex = joinGitPath(ctx, `usagii-rewind-${randomUUID()}.index`);
    const env = { GIT_INDEX_FILE: tmpIndex };
    try {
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
        ['add', target.untrackedComplete ? '-A' : '-u', '--', '.'],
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

      const conflict = await this.detectUntrackedCheckoutConflict(
        ctx,
        target,
        restored,
        restoredStatuses,
        captureUntracked,
        env,
      );
      if (conflict) return { ok: false, reason: conflict };

      await this.mustGit(ctx.topRoute, ['read-tree', '--reset', '-u', tree], env);
      return { ok: true, restored, removed };
    } finally {
      rmSync(fsGitPath(ctx, tmpIndex), { force: true });
      rmSync(`${fsGitPath(ctx, tmpIndex)}.lock`, { force: true });
    }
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
        const ignoredUnderDir = await this.git(
          ctx.topRoute,
          ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', rel],
          { env: READ_ENV },
        );
        if (ignoredUnderDir.exitCode !== 0 || ignoredUnderDir.stdout.length > 0) {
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
    const blob = (await this.store.listBlobs({ checkpointId: record.checkpointId })).find(
      (b) => b.relPath === rel,
    );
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
    const fsTop = route.env === 'wsl' ? toWslUnc(route.distro, gitTop) : normalize(gitTop);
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

function cacheKey(threadId: string, turnId: string): string {
  return `${threadId}\u0000${turnId}`;
}

function sameWorktreeRoot(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const slash = p.replaceAll('\\', '/').replace(/\/+$/, '');
    return /^[A-Za-z]:/.test(slash) ? slash.toLowerCase() : slash;
  };
  return norm(a) === norm(b);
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
  options: { readonly forWrite: boolean },
): string {
  if (!relPath || relPath.includes('\0')) {
    throw new Error('invalid_path');
  }
  if (relPath.startsWith('/') || relPath.startsWith('\\') || /^[A-Za-z]:/.test(relPath)) {
    throw new Error('invalid_path');
  }
  const segments = relPath.split(/[\\/]/);
  if (segments.some((s) => s === '' || s === '.' || s === '..' || s.includes(':'))) {
    throw new Error('invalid_path');
  }
  const rootClass = classifyPath(worktreeRoot);
  if (rootClass.kind === 'unc') throw new Error('invalid_path');
  if (rootClass.kind === 'windows' && segments.some((s) => /[. ]$/.test(s))) {
    // Native Windows NTFS strips trailing spaces/dots; refuse rather than aliasing another file.
    throw new Error('unrepresentable_path');
  }
  const isWinStyle = rootClass.kind === 'windows' || rootClass.kind === 'wsl';
  const rootReal = realpathSync(worktreeRoot);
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
      missing.unshift(cursor.slice(parent.length).replace(/^[\\/]+/, ''));
      cursor = parent;
    }
    const baseReal = realpathSync(cursor);
    targetReal = missing.length === 0 ? baseReal : resolve(baseReal, ...missing);
  } else {
    targetReal = realpathSync(lexicalTarget);
  }
  if (!isInside(targetReal)) throw new Error('invalid_path');
  return targetReal;
}

function refused(reason: string): CheckpointRewindResult {
  return {
    rewound: false,
    restoredFiles: [],
    removedFiles: [],
    skippedFiles: [],
    skippedReasons: { _: reason },
    rewoundTurnIds: [],
  };
}

/** The single outermost match (nested same-name nodes collapse to their container). */
function outermostUnique(matches: readonly SymbolRange[]): SymbolRange | null | 'ambiguous' {
  const hasOffsets = (s: SymbolRange): boolean =>
    s.startIndex !== undefined && s.endIndex !== undefined;
  const contains = (outer: SymbolRange, inner: SymbolRange): boolean => {
    if (hasOffsets(outer) && hasOffsets(inner)) {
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
  };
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
