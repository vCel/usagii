import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { classifyPath, toWslUnc } from '../wsl/paths';
import {
  defaultGitExec,
  type GitExecFn,
  GitServiceError,
  MUTATING_GIT_TIMEOUT_MS,
} from './service';
import { type GitRoute, resolveGit, toProcessArgv } from './which-git';

/**
 * @primitive WorktreeManager
 * @invariants
 * - Spins up an isolated `git worktree` branch (`usagii/<slug>`) on either Windows native Git or `wsl.exe -d <distro> --exec git` via `which-git.ts`.
 * - WSL repos (`\\wsl.localhost\<distro>\…` or a Linux path + distro) derive the sibling target with POSIX path semantics from the Linux path; git always receives the Linux path, and the result keeps the caller's path style (UNC in → UNC out, Linux in → Linux out).
 * - Never overwrites an existing checkout directory: existence is checked through a Windows-visible path (`toWslUnc` for WSL), and `git worktree add` refuses existing targets too.
 * - Branch names are validated against git's ref-format rules before any git call; a branch collision retries with a fresh suffix (at most 3 attempts).
 * - Rolls back (`worktree remove --force` + `branch -D`) if `bindThread` throws after creation.
 * - `createWorktree({ detach: true })` checks out a detached HEAD (no branch) for isolated runs.
 * - `removeWorktree` only removes linked worktrees listed by `git worktree list` (never the main one) and never runs `worktree prune`, which can delete a concurrent `worktree add`'s folder.
 * - `removeWorktree({ deleteBranch })` validates the branch name and checks `refs/heads/<branch>` exists before `worktree remove`, so a bad or missing branch is rejected (`invalid_worktree`) with nothing removed; the branch is deleted after the worktree.
 * - `pollStatusSafe` is single-flight per path, skips while `index.lock` exists, reads with `--no-optional-locks` / `GIT_OPTIONAL_LOCKS=0` (no index refresh writes) and never fetches or touches `FETCH_HEAD`.
 * @consumers `WorkspaceService`, Chat composer `+ Worktree` toggle, Subagent `isolated-worktree` runs, Multi-Run + Fusion, `packages/engine/test/worktree-manager.test.ts`, `packages/engine/test/checkpoints-worktrees.test.ts`
 */

export interface CreateAndBindWorktreeInput {
  readonly repoPath: string;
  readonly branchPrefix?: string;
  readonly slug?: string;
  readonly distro?: string;
  readonly bindThread?: (worktreePath: string, branch: string) => Promise<void> | void;
}

export interface CreatedWorktreeResult {
  readonly worktreePath: string;
  /** The new branch; `''` for a detached worktree. */
  readonly branch: string;
  readonly envKind: 'windows' | 'wsl';
  readonly detached: boolean;
  /** `HEAD` of the new checkout, when it could be read. */
  readonly headOid: string | null;
}

const MAX_CREATE_ATTEMPTS = 3;

function sanitizeSlug(raw: string | undefined): string {
  const cleaned = (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || randomUUID().slice(0, 8);
}

function normalizePrefix(raw: string | undefined): string {
  const cleaned = (raw ?? 'usagii')
    .replace(/[^a-zA-Z0-9/_-]/g, '')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+|\/+$/g, '');
  return cleaned || 'usagii';
}

/**
 * Local equivalent of `git check-ref-format --branch` for the characters we allow, so validation
 * costs no process spawn: no empty/`.`-leading/`.lock` components, no `..`, `//`, `@{`, control
 * or special characters, no leading `-`, no trailing `/` or `.`.
 */
export function isValidBranchName(name: string): boolean {
  if (!name || name === '@' || name.startsWith('-') || name.endsWith('/') || name.endsWith('.')) {
    return false;
  }
  for (let i = 0; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  if (/[~^:?*[\\]/.test(name) || name.includes('..') || name.includes('@{')) {
    return false;
  }
  return name.split('/').every((c) => c.length > 0 && !c.startsWith('.') && !c.endsWith('.lock'));
}

interface TargetLayout {
  /** Path handed to `git worktree add` (Linux path for WSL). */
  readonly gitTarget: string;
  /** Path returned/bound, in the caller's style. */
  readonly resultPath: string;
  /** Windows-visible path used for the existence check. */
  readonly probePath: string;
}

function layoutTarget(
  repoPath: string,
  route: ReturnType<typeof resolveGit>,
  slug: string,
): TargetLayout {
  if (route.env === 'wsl') {
    const classified = classifyPath(repoPath);
    const linuxRepo =
      classified.kind === 'wsl'
        ? classified.linuxPath
        : posix.normalize(repoPath.replaceAll('\\', '/'));
    const trimmed = linuxRepo.length > 1 ? linuxRepo.replace(/\/+$/, '') : linuxRepo;
    const target = posix.join(
      posix.dirname(trimmed),
      `${posix.basename(trimmed) || 'repo'}-${slug}`,
    );
    const unc = toWslUnc(route.distro, target);
    return {
      gitTarget: target,
      resultPath: classified.kind === 'wsl' ? unc : target,
      probePath: unc,
    };
  }
  const target = win32.join(
    win32.dirname(repoPath),
    `${win32.basename(repoPath) || 'repo'}-${slug}`,
  );
  return { gitTarget: target, resultPath: target, probePath: target };
}

export interface CreateWorktreeInput {
  readonly repoPath: string;
  readonly branchPrefix?: string;
  readonly slug?: string;
  readonly distro?: string;
  /** Detached-HEAD checkout (no branch is created); used by isolated subagent / multi-run trees. */
  readonly detach?: boolean;
  /** Commit-ish to check out; defaults to `HEAD`. Must be a plain ref or object id. */
  readonly baseRef?: string;
  /** Read the new checkout's `HEAD` oid (one extra git call). Default true. */
  readonly readHead?: boolean;
}

export interface RemoveWorktreeInput {
  readonly repoPath: string;
  /** The linked worktree to remove, in any path style `createWorktree` returned. */
  readonly worktreePath: string;
  readonly distro?: string;
  /** Also delete this branch (`branch -D`) after the worktree is gone. */
  readonly deleteBranch?: string;
  /** Pass `--force` (discards uncommitted changes in the worktree). Default false. */
  readonly force?: boolean;
}

/** One non-blocking status read; `skipped` means a git operation held the index and nothing ran. */
export type WorktreeStatusSnapshot =
  | {
      readonly skipped: false;
      readonly branch: string | null;
      readonly headOid: string | null;
      readonly ahead: number;
      readonly behind: number;
      readonly changedCount: number;
      readonly untrackedCount: number;
      readonly dirty: boolean;
    }
  | { readonly skipped: true; readonly reason: 'index_locked' | 'not_a_repo' };

const BASE_REF_RE = /^(?:[0-9a-f]{7,64}|HEAD|[A-Za-z0-9][A-Za-z0-9._/-]{0,199})$/;
const OID_LINE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

function linuxView(path: string): string {
  const classified = classifyPath(path);
  return classified.kind === 'wsl' ? classified.linuxPath : path;
}

function samePath(a: string, b: string, wsl: boolean): boolean {
  // WSL paths are Linux coordinates: `\` is a filename character and case matters, so only
  // trailing `/` are dropped. Native Windows paths fold separators and case.
  const norm = (p: string) =>
    wsl ? p.replace(/\/+$/, '') : p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

export class WorktreeManager {
  private readonly execGit: GitExecFn;
  private readonly pathExists: (targetPath: string) => boolean;
  private readonly resolveRoute: (repoPath: string, distro?: string) => GitRoute;
  private readonly readTextFile: (targetPath: string) => string | null;
  private readonly pollsInFlight = new Map<string, Promise<WorktreeStatusSnapshot>>();

  constructor(
    options: {
      readonly execGit?: GitExecFn;
      readonly pathExists?: (targetPath: string) => boolean;
      /** Reads a small text file through a Windows-visible path; `null` when it does not exist. */
      readonly readTextFile?: (targetPath: string) => string | null;
      /** Git argv route for a path; defaults to `resolveGit` (`git.exe` or `wsl.exe -d <distro>`). */
      readonly resolveRoute?: (repoPath: string, distro?: string) => GitRoute;
    } = {},
  ) {
    this.execGit = options.execGit ?? defaultGitExec;
    this.pathExists = options.pathExists ?? existsSync;
    this.resolveRoute = options.resolveRoute ?? resolveGit;
    this.readTextFile = options.readTextFile ?? readTextFileOrNull;
  }

  private route(repoPath: string, distro?: string): GitRoute {
    try {
      return this.resolveRoute(repoPath, distro);
    } catch {
      throw new GitServiceError('invalid_worktree');
    }
  }

  /**
   * `git worktree add` beside the repo (`<repo>-<slug>`): a new `usagii/<slug>` branch, or a
   * detached HEAD with `detach: true`. Never reuses an existing directory; branch collisions retry
   * with a fresh suffix (at most 3 attempts).
   */
  async createWorktree(input: CreateWorktreeInput): Promise<CreatedWorktreeResult> {
    const route = this.route(input.repoPath, input.distro);
    const baseArgv = toProcessArgv(route);
    const prefix = normalizePrefix(input.branchPrefix);
    const baseSlug = sanitizeSlug(input.slug);
    const baseRef = input.baseRef ?? 'HEAD';
    if (!BASE_REF_RE.test(baseRef) || baseRef.includes('..') || baseRef.startsWith('-')) {
      throw new GitServiceError('invalid_worktree');
    }

    for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt += 1) {
      const slug = attempt === 0 ? baseSlug : `${baseSlug}-${randomUUID().slice(0, 4)}`;
      const branch = input.detach ? null : `${prefix}/${slug}`;
      if (branch !== null && !isValidBranchName(branch)) {
        throw new GitServiceError('invalid_worktree');
      }
      const layout = layoutTarget(input.repoPath, route, slug);
      if (this.pathExists(layout.probePath)) {
        if (attempt === 0 && input.slug !== undefined) {
          // The caller asked for this exact slug: never silently pick another folder.
          throw new GitServiceError('invalid_worktree');
        }
        continue;
      }

      const res = await this.execGit(
        [
          ...baseArgv,
          'worktree',
          'add',
          ...(branch === null ? ['--detach'] : ['-b', branch]),
          layout.gitTarget,
          baseRef,
        ],
        { timeoutMs: MUTATING_GIT_TIMEOUT_MS },
      );
      if (res.exitCode !== 0) {
        if (branch === null) throw new GitServiceError('git_failed');
        // Retry only when the failure is a branch-name collision.
        const collided = await this.execGit([
          ...baseArgv,
          'show-ref',
          '--verify',
          '--quiet',
          `refs/heads/${branch}`,
        ]).then(
          (r) => r.exitCode === 0,
          () => false,
        );
        if (collided && attempt < MAX_CREATE_ATTEMPTS - 1) continue;
        throw new GitServiceError('git_failed');
      }
      const head =
        input.readHead === false
          ? null
          : await this.execGit([
              ...toProcessArgv({
                ...route,
                command: [route.command[0] ?? 'git', '-C', layout.gitTarget],
              }),
              'rev-parse',
              'HEAD',
            ]).catch(() => null);
      const headLine = head?.exitCode === 0 ? head.stdout.trim() : '';
      return {
        worktreePath: layout.resultPath,
        branch: branch ?? '',
        envKind: route.env,
        detached: branch === null,
        headOid: OID_LINE.test(headLine) ? headLine : null,
      };
    }
    throw new GitServiceError('git_failed');
  }

  /**
   * Removes a linked worktree (`git worktree remove [--force]`) and optionally its branch. Refuses
   * the main worktree and paths that are not worktrees of `repoPath`. `deleteBranch` is checked
   * before anything is removed: it must be an existing local branch (`show-ref --verify` on
   * `refs/heads/<name>`, never a same-named tag) not checked out in any other worktree. Never
   * runs `worktree prune`, which can delete the folder of a concurrent `worktree add`.
   */
  async removeWorktree(input: RemoveWorktreeInput): Promise<void> {
    // Reject a bad branch before anything changes, never after the worktree is already gone.
    if (input.deleteBranch !== undefined && !isValidBranchName(input.deleteBranch)) {
      throw new GitServiceError('invalid_worktree');
    }
    const route = this.route(input.repoPath, input.distro);
    const baseArgv = toProcessArgv(route);
    let target = input.worktreePath;
    if (route.env === 'wsl') {
      let classified: ReturnType<typeof classifyPath>;
      try {
        classified = classifyPath(input.worktreePath);
      } catch {
        throw new GitServiceError('invalid_worktree');
      }
      if (classified.kind === 'wsl') {
        if (classified.distro.toLowerCase() !== route.distro.toLowerCase()) {
          throw new GitServiceError('invalid_worktree');
        }
        target = classified.linuxPath;
      } else if (classified.kind === 'posix') {
        target = classified.path;
      } else {
        throw new GitServiceError('invalid_worktree');
      }
    }
    const listed = await this.execGit([...baseArgv, 'worktree', 'list', '--porcelain', '-z']);
    if (listed.exitCode !== 0) throw new GitServiceError('git_failed');
    // Records: `worktree <path>` then attribute lines (`HEAD …`, `branch refs/heads/…`, …).
    const records: { path: string; branch: string | null }[] = [];
    for (const line of listed.stdout.split('\0')) {
      if (line.startsWith('worktree ')) {
        records.push({ path: line.slice('worktree '.length), branch: null });
      } else if (line.startsWith('branch ')) {
        const last = records[records.length - 1];
        if (last) last.branch = line.slice('branch '.length);
      }
    }
    const paths = records.map((r) => r.path);
    const idx = paths.findIndex((p) => samePath(p, target, route.env === 'wsl'));
    // Index 0 is always the main worktree.
    if (idx <= 0) throw new GitServiceError('invalid_worktree');
    if (input.deleteBranch !== undefined) {
      const ref = `refs/heads/${input.deleteBranch}`;
      // Exact local branch ref: `rev-parse --verify` would DWIM-resolve a same-named tag too.
      const exists = await this.execGit([...baseArgv, 'show-ref', '--verify', '--quiet', ref]);
      if (exists.exitCode !== 0) throw new GitServiceError('invalid_worktree');
      // `branch -D` fails for a branch checked out in another worktree: refuse before removing.
      if (records.some((r, i) => i !== idx && r.branch === ref)) {
        throw new GitServiceError('invalid_worktree');
      }
      // A worktree paused in a rebase or bisect lists as detached, yet Git still treats the branch
      // as in use there and would refuse `branch -D` after the removal: check those too, and refuse
      // when ownership cannot be established.
      for (let i = 0; i < records.length; i += 1) {
        const record = records[i];
        if (i === idx || !record || record.branch !== null) continue;
        if (await this.worktreeMayUseBranch(route, baseArgv, record.path, input.deleteBranch)) {
          throw new GitServiceError('invalid_worktree');
        }
      }
    }
    const res = await this.execGit(
      [
        ...baseArgv,
        'worktree',
        'remove',
        ...(input.force ? ['--force'] : []),
        paths[idx] as string,
      ],
      { timeoutMs: MUTATING_GIT_TIMEOUT_MS },
    );
    if (res.exitCode !== 0) throw new GitServiceError('git_failed');
    if (input.deleteBranch !== undefined) {
      const del = await this.execGit([...baseArgv, 'branch', '-D', input.deleteBranch]);
      if (del.exitCode !== 0) throw new GitServiceError('git_failed');
    }
  }

  /**
   * True when the detached worktree at `worktreePath` is rebasing or bisecting `branch` (Git's own
   * `branch -D` ownership rule), or when that cannot be established (a failed probe or read).
   */
  private async worktreeMayUseBranch(
    route: GitRoute,
    baseArgv: readonly string[],
    worktreePath: string,
    branch: string,
  ): Promise<boolean> {
    const markers = ['rebase-merge/head-name', 'rebase-apply/head-name', 'BISECT_START'];
    const res = await this.execGit([
      ...baseArgv,
      '-C',
      worktreePath,
      'rev-parse',
      '--path-format=absolute',
      ...markers.flatMap((m) => ['--git-path', m]),
    ]).catch(() => null);
    if (res?.exitCode !== 0) return true;
    const gitPaths = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (gitPaths.length !== markers.length) return true;
    for (const gitPath of gitPaths) {
      let content: string | null;
      try {
        content = this.readTextFile(
          route.env === 'wsl' ? toWslUnc(route.distro, gitPath) : gitPath,
        );
      } catch {
        return true;
      }
      if (content === null) continue;
      const name = content.trim();
      if (name === `refs/heads/${branch}` || name === branch) return true;
    }
    return false;
  }

  /**
   * Background-safe status read: skips while another git process holds `index.lock`, runs
   * `--no-optional-locks status --porcelain=v2 --branch -z` (never refreshes or writes the index),
   * never fetches and never touches `FETCH_HEAD`. Concurrent polls of one path share a run.
   */
  pollStatusSafe(input: {
    readonly worktreePath: string;
    readonly distro?: string;
  }): Promise<WorktreeStatusSnapshot> {
    const key = `${input.distro ?? ''}\u0000${input.worktreePath}`;
    const pending = this.pollsInFlight.get(key);
    if (pending) return pending;
    const run = this.pollOnce(input).finally(() => {
      if (this.pollsInFlight.get(key) === run) this.pollsInFlight.delete(key);
    });
    this.pollsInFlight.set(key, run);
    return run;
  }

  private async pollOnce(input: {
    readonly worktreePath: string;
    readonly distro?: string;
  }): Promise<WorktreeStatusSnapshot> {
    const route = this.route(input.worktreePath, input.distro);
    const baseArgv = toProcessArgv(route);
    const gitDirRes = await this.execGit(
      [...baseArgv, '--no-optional-locks', 'rev-parse', '--absolute-git-dir'],
      { env: { GIT_OPTIONAL_LOCKS: '0' } },
    ).catch(() => null);
    const gitDir = gitDirRes?.exitCode === 0 ? gitDirRes.stdout.trim() : '';
    if (!gitDir) return { skipped: true, reason: 'not_a_repo' };
    const lockPath =
      route.env === 'wsl'
        ? toWslUnc(route.distro, `${gitDir.replace(/\/+$/, '')}/index.lock`)
        : win32.isAbsolute(gitDir) && /^[A-Za-z]:/.test(gitDir)
          ? win32.join(gitDir, 'index.lock')
          : posix.join(gitDir, 'index.lock');
    if (this.pathExists(lockPath)) return { skipped: true, reason: 'index_locked' };

    const res = await this.execGit(
      [
        ...baseArgv,
        '--no-optional-locks',
        'status',
        '--porcelain=v2',
        '--branch',
        '-z',
        '--untracked-files=normal',
      ],
      { env: { GIT_OPTIONAL_LOCKS: '0' } },
    );
    if (res.exitCode !== 0) throw new GitServiceError('git_failed');
    let branch: string | null = null;
    let headOid: string | null = null;
    let ahead = 0;
    let behind = 0;
    let changedCount = 0;
    let untrackedCount = 0;
    const records = res.stdout.split('\0');
    for (let i = 0; i < records.length; i += 1) {
      const rec = records[i] ?? '';
      if (!rec) continue;
      if (rec.startsWith('# branch.oid ')) {
        const oid = rec.slice('# branch.oid '.length);
        headOid = OID_LINE.test(oid) ? oid : null;
      } else if (rec.startsWith('# branch.head ')) {
        const head = rec.slice('# branch.head '.length);
        branch = head === '(detached)' ? null : head;
      } else if (rec.startsWith('# branch.ab ')) {
        const m = /^# branch\.ab \+(\d+) -(\d+)$/.exec(rec);
        ahead = Number(m?.[1] ?? 0);
        behind = Number(m?.[2] ?? 0);
      } else if (rec.startsWith('? ')) {
        untrackedCount += 1;
      } else if (rec.startsWith('1 ') || rec.startsWith('u ')) {
        changedCount += 1;
      } else if (rec.startsWith('2 ')) {
        changedCount += 1;
        i += 1; // A rename/copy record is followed by its original path.
      }
    }
    return {
      skipped: false,
      branch,
      headOid,
      ahead,
      behind,
      changedCount,
      untrackedCount,
      dirty: changedCount + untrackedCount > 0,
    };
  }

  /** `createWorktree` (new branch) + `bindThread`, rolling the worktree and branch back if binding throws. */
  async createAndBindWorktree(input: CreateAndBindWorktreeInput): Promise<CreatedWorktreeResult> {
    const created = await this.createWorktree({
      repoPath: input.repoPath,
      readHead: false,
      ...(input.branchPrefix !== undefined ? { branchPrefix: input.branchPrefix } : {}),
      ...(input.slug !== undefined ? { slug: input.slug } : {}),
      ...(input.distro !== undefined ? { distro: input.distro } : {}),
    });
    try {
      if (input.bindThread) {
        await input.bindThread(created.worktreePath, created.branch);
      }
      return created;
    } catch (error) {
      // A post-create step failed: roll back the worktree and branch so a partial
      // creation never leaks. Rollback errors are ignored; the original error wins.
      const route = this.route(input.repoPath, input.distro);
      const baseArgv = toProcessArgv(route);
      const gitTarget =
        route.env === 'wsl' ? linuxView(created.worktreePath) : created.worktreePath;
      await this.execGit([...baseArgv, 'worktree', 'remove', '--force', gitTarget]).catch(
        () => undefined,
      );
      await this.execGit([...baseArgv, 'branch', '-D', created.branch]).catch(() => undefined);
      throw error;
    }
  }
}

function readTextFileOrNull(targetPath: string): string | null {
  try {
    return readFileSync(targetPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}
