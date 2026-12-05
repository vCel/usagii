import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { classifyPath, toWslUnc } from '../wsl/paths';
import { defaultGitExec, type GitExecFn, GitServiceError } from './service';
import { resolveGit, toProcessArgv } from './which-git';

/**
 * @primitive WorktreeManager
 * @invariants
 * - Spins up an isolated `git worktree` branch (`usagii/<slug>`) on either Windows native Git or `wsl.exe -d <distro> --exec git` via `which-git.ts`.
 * - WSL repos (`\\wsl.localhost\<distro>\…` or a Linux path + distro) derive the sibling target with POSIX path semantics from the Linux path; git always receives the Linux path, and the result keeps the caller's path style (UNC in → UNC out, Linux in → Linux out).
 * - Never overwrites an existing checkout directory: existence is checked through a Windows-visible path (`toWslUnc` for WSL), and `git worktree add` refuses existing targets too.
 * - Branch names are validated against git's ref-format rules before any git call; a branch collision retries with a fresh suffix (at most 3 attempts).
 * - Rolls back (`worktree remove --force` + `branch -D`) if `bindThread` throws after creation.
 * @consumers `WorkspaceService`, Chat composer `+ Worktree` toggle, `packages/engine/test/worktree-manager.test.ts`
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
  readonly branch: string;
  readonly envKind: 'windows' | 'wsl';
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

export class WorktreeManager {
  private readonly execGit: GitExecFn;
  private readonly pathExists: (targetPath: string) => boolean;

  constructor(
    options: {
      readonly execGit?: GitExecFn;
      readonly pathExists?: (targetPath: string) => boolean;
    } = {},
  ) {
    this.execGit = options.execGit ?? defaultGitExec;
    this.pathExists = options.pathExists ?? existsSync;
  }

  async createAndBindWorktree(input: CreateAndBindWorktreeInput): Promise<CreatedWorktreeResult> {
    let route: ReturnType<typeof resolveGit>;
    try {
      route = resolveGit(input.repoPath, input.distro);
    } catch {
      throw new GitServiceError('invalid_worktree');
    }
    const baseArgv = toProcessArgv(route);
    const prefix = normalizePrefix(input.branchPrefix);
    const baseSlug = sanitizeSlug(input.slug);

    for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt += 1) {
      const slug = attempt === 0 ? baseSlug : `${baseSlug}-${randomUUID().slice(0, 4)}`;
      const branch = `${prefix}/${slug}`;
      if (!isValidBranchName(branch)) {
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

      const res = await this.execGit([
        ...baseArgv,
        'worktree',
        'add',
        '-b',
        branch,
        layout.gitTarget,
        'HEAD',
      ]);
      if (res.exitCode !== 0) {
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

      try {
        if (input.bindThread) {
          await input.bindThread(layout.resultPath, branch);
        }
        return { worktreePath: layout.resultPath, branch, envKind: route.env };
      } catch (error) {
        // A post-create step failed: roll back the worktree and branch so a partial
        // creation never leaks. Rollback errors are ignored; the original error wins.
        await this.execGit([...baseArgv, 'worktree', 'remove', '--force', layout.gitTarget]).catch(
          () => undefined,
        );
        await this.execGit([...baseArgv, 'branch', '-D', branch]).catch(() => undefined);
        throw error;
      }
    }
    throw new GitServiceError('git_failed');
  }
}
