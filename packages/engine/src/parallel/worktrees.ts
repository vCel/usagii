import { randomUUID } from 'node:crypto';
import { lstatSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, resolve } from 'node:path';
import type { ParallelCandidate } from '@usagii/shared';
import { defaultGitExec, MUTATING_GIT_TIMEOUT_MS } from '../git/service';
import { type GitRoute, resolveGit, toProcessArgv } from '../git/which-git';

export interface GitCommandOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Argv-only git runner (never a shell). `stdin` feeds e.g. a patch to `git apply -`; `env` adds
 * variables on top of the runner's own child environment (e.g. `GIT_INDEX_FILE` for a temporary
 * index). Runners that ignore `env` are detected by `snapshotWorkingTreeBase`, which then falls back.
 */
export type GitCommandRunner = (
  argv: readonly string[],
  options?: { readonly stdin?: string; readonly env?: Readonly<Record<string, string>> },
) => Promise<GitCommandOutput>;

export class ParallelWorktreeError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'ParallelWorktreeError';
    this.code = code;
  }
}

async function defaultGitRunner(
  argv: readonly string[],
  options?: { readonly stdin?: string; readonly env?: Readonly<Record<string, string>> },
): Promise<GitCommandOutput> {
  const res = await defaultGitExec(argv, {
    ...(options?.stdin !== undefined ? { stdin: options.stdin } : {}),
    ...(options?.env !== undefined ? { env: options.env } : {}),
    timeoutMs: MUTATING_GIT_TIMEOUT_MS,
  });
  return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr };
}

function joinWorktreePath(repoPath: string, suffix: string): string {
  if (repoPath.startsWith('\\\\wsl') || repoPath.startsWith('/')) {
    const clean = repoPath.replace(/[/\\]+$/, '');
    return `${clean}/.usagii-worktrees/${suffix}`;
  }
  return join(dirname(repoPath), '.usagii-worktrees', suffix);
}

/**
 * Plans 1-6 isolated candidates with disjoint worktrees, branches, dev-server port leases,
 * terminal slots, and browser target IDs from one immutable base OID.
 */
export function planIsolatedCandidates(input: {
  readonly runId: string;
  readonly repoPath: string;
  readonly baseOid: string;
  readonly candidateRoutes: readonly string[];
  readonly basePort?: number;
  readonly now: () => number;
}): ParallelCandidate[] {
  if (input.candidateRoutes.length < 1 || input.candidateRoutes.length > 6) {
    throw new ParallelWorktreeError('invalid_candidate_count');
  }
  const basePort = input.basePort ?? 4300;
  const ts = input.now();
  return input.candidateRoutes.map((routeId, i) => {
    const idx = i + 1;
    const candidateId = `${input.runId}-c${idx}`;
    return {
      candidateId,
      runId: input.runId,
      label: `Candidate ${idx}`,
      routeId,
      branchName: `usagii-cand-${input.runId}-${idx}`,
      worktreePath: joinWorktreePath(input.repoPath, `${input.runId}-${idx}`),
      baseOid: input.baseOid,
      devServerPort: basePort + idx,
      terminalSlotId: `pty-${input.runId}-${idx}`,
      browserTargetId: `browser-${input.runId}-${idx}`,
      status: 'pending',
      patchHash: null,
      indexVersion: null,
      changedFiles: [],
      testPassed: null,
      testSummary: null,
      updatedAt: ts,
    };
  });
}

/**
 * Verifies every candidate owns strictly disjoint branch, worktree, port, terminal, and browser slots.
 */
export function verifyCandidateIsolation(candidates: readonly ParallelCandidate[]): void {
  const branches = new Set<string>();
  const worktrees = new Set<string>();
  const ports = new Set<number>();
  const terminals = new Set<string>();
  const browsers = new Set<string>();

  for (const c of candidates) {
    if (
      branches.has(c.branchName) ||
      worktrees.has(c.worktreePath) ||
      ports.has(c.devServerPort) ||
      terminals.has(c.terminalSlotId) ||
      browsers.has(c.browserTargetId)
    ) {
      throw new ParallelWorktreeError('isolation_violation');
    }
    branches.add(c.branchName);
    worktrees.add(c.worktreePath);
    ports.add(c.devServerPort);
    terminals.add(c.terminalSlotId);
    browsers.add(c.browserTargetId);
  }
}

/**
 * Creates a Git worktree through `resolveGit` / `toProcessArgv`, ensuring WSL repos
 * always execute `wsl.exe -d <distro> --exec git` and never invoke Windows `git.exe`.
 */
export async function createIsolatedWorktree(input: {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly branchName: string;
  readonly baseOid: string;
  readonly distro?: string;
  readonly runner?: GitCommandRunner;
}): Promise<void> {
  const spec = resolveGit(input.repoPath, input.distro);
  const targetWt =
    spec.env === 'wsl'
      ? input.worktreePath.replace(/\\\\wsl(?:\.localhost|\$)\\[^\\]+/i, '').replace(/\\/g, '/')
      : input.worktreePath;
  const argv = [
    ...toProcessArgv(spec),
    'worktree',
    'add',
    '-B',
    input.branchName,
    targetWt,
    input.baseOid,
  ];
  const runner = input.runner ?? defaultGitRunner;
  const res = await runner(argv);
  if (res.exitCode !== 0) {
    throw new ParallelWorktreeError('git_worktree_failed', res.stderr || 'worktree add failed');
  }
}

/**
 * @primitive cleanupIsolatedWorktree
 * @invariants Removes an isolated Git worktree (`worktree remove --force`) and optionally deletes
 * its temporary branch (`branch -D`) via `resolveGit` / `toProcessArgv` (zero shell, WSL-safe).
 * Never throws when a worktree or branch is already gone; reports booleans for each step.
 * @consumers `DurableChatService` (subagent worktree teardown), `ParallelFusionService`,
 * `packages/engine/test/subagent-worker-store.test.ts`
 */
export async function cleanupIsolatedWorktree(input: {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly branchName?: string;
  readonly distro?: string;
  readonly runner?: GitCommandRunner;
}): Promise<{ readonly worktreeRemoved: boolean; readonly branchDeleted: boolean }> {
  const spec = resolveGit(input.repoPath, input.distro);
  const baseArgv = toProcessArgv(spec);
  const targetWt =
    spec.env === 'wsl'
      ? input.worktreePath.replace(/\\\\wsl(?:\.localhost|\$)\\[^\\]+/i, '').replace(/\\/g, '/')
      : input.worktreePath;
  const runner = input.runner ?? defaultGitRunner;
  const wtRes = await runner([...baseArgv, 'worktree', 'remove', '--force', targetWt]).catch(
    () => ({ exitCode: 1, stdout: '', stderr: '' }),
  );
  let branchDeleted = false;
  if (input.branchName) {
    const brRes = await runner([...baseArgv, 'branch', '-D', input.branchName]).catch(() => ({
      exitCode: 1,
      stdout: '',
      stderr: '',
    }));
    branchDeleted = brRes.exitCode === 0;
  }
  return { worktreeRemoved: wtRes.exitCode === 0, branchDeleted };
}

/** Linux-side path for a WSL git route (`\\wsl$\<distro>\x` / backslashes -> `/x`). */
function toWslLinuxPath(path: string): string {
  return path.replace(/^\\\\wsl(?:\.localhost|\$)\\[^\\]+/i, '').replace(/\\/g, '/');
}

const OID_RE = /^[0-9a-f]{40,64}$/;

function firstOid(stdout: string): string | null {
  const line = stdout.trim().split(/\r?\n/)[0]?.trim() ?? '';
  return OID_RE.test(line) ? line : null;
}

/**
 * @primitive buildSubagentWorktreePath
 * @invariants Pure. Places a subagent worktree at `<git-common-dir>/usagii-worktrees/<runId>`
 * (inside the repository's own git dir, never a sibling of the repo). `runId` is sanitized to
 * `[A-Za-z0-9_-]`. WSL routes (`wsl: true`) build a POSIX path with `path.posix` (a Windows `join`
 * would yield `\home\...`); a relative common dir is resolved against the repo path.
 * @consumers `resolveSubagentWorktreePath`, `packages/engine/test/subagent-worktree-merge.integration.test.ts`
 */
export function buildSubagentWorktreePath(input: {
  readonly repoPath: string;
  readonly gitCommonDir: string;
  readonly runId: string;
  readonly wsl: boolean;
}): string {
  const safeRunId = input.runId.replace(/[^a-zA-Z0-9_-]/g, '') || 'run';
  const common = input.gitCommonDir.trim();
  if (input.wsl) {
    const linuxCommon = toWslLinuxPath(common);
    const base = posix.isAbsolute(linuxCommon)
      ? linuxCommon
      : posix.join(toWslLinuxPath(input.repoPath), linuxCommon);
    return posix.join(base, 'usagii-worktrees', safeRunId);
  }
  const base = isAbsolute(common) ? resolve(common) : resolve(input.repoPath, common);
  return join(base, 'usagii-worktrees', safeRunId);
}

/**
 * @primitive resolveSubagentWorktreePath
 * @invariants Runs `git rev-parse --git-common-dir` through `resolveGit` / `toProcessArgv`
 * (argv only, WSL-aware) and returns `buildSubagentWorktreePath(...)`. Throws
 * `ParallelWorktreeError('git_worktree_failed')` when git fails.
 * @consumers `DurableChatService` (subagent `workspaceMode === 'worktree'` prepare),
 * `packages/engine/test/subagent-worktree-merge.integration.test.ts`
 */
export async function resolveSubagentWorktreePath(input: {
  readonly repoPath: string;
  readonly runId: string;
  readonly distro?: string;
  readonly runner?: GitCommandRunner;
}): Promise<string> {
  const spec = resolveGit(input.repoPath, input.distro);
  const runner = input.runner ?? defaultGitRunner;
  const res = await runner([...toProcessArgv(spec), 'rev-parse', '--git-common-dir']);
  const commonDir = res.stdout.trim().split(/\r?\n/)[0]?.trim() ?? '';
  if (res.exitCode !== 0 || !commonDir) {
    throw new ParallelWorktreeError(
      'git_worktree_failed',
      res.stderr || 'rev-parse --git-common-dir failed',
    );
  }
  return buildSubagentWorktreePath({
    repoPath: input.repoPath,
    gitCommonDir: commonDir,
    runId: input.runId,
    wsl: spec.env === 'wsl',
  });
}

/** Above this many untracked, non-ignored files the subagent snapshot is tracked-only. */
export const SNAPSHOT_UNTRACKED_MAX_FILES = 5_000;
/** Above this many bytes of untracked, non-ignored files the subagent snapshot is tracked-only. */
export const SNAPSHOT_UNTRACKED_MAX_BYTES = 50 * 1024 * 1024;
const SNAPSHOT_COMMIT_MESSAGE = 'usagii subagent snapshot';

/** Tracked-only base: `git stash create` (index + tracked edits), else `HEAD`. */
async function snapshotTrackedBase(
  git: readonly string[],
  runner: GitCommandRunner,
): Promise<string> {
  const stash = await runner([...git, 'stash', 'create']).catch(() => null);
  const stashOid = stash && stash.exitCode === 0 ? firstOid(stash.stdout) : null;
  if (stashOid) return stashOid;
  const head = await runner([...git, 'rev-parse', 'HEAD']);
  const headOid = head.exitCode === 0 ? firstOid(head.stdout) : null;
  if (!headOid) {
    throw new ParallelWorktreeError('git_worktree_failed', head.stderr || 'rev-parse HEAD failed');
  }
  return headOid;
}

function normalizeGitPathForCompare(path: string, windows: boolean): string {
  const p = path.trim().replace(/\\/g, '/');
  return windows ? p.toLowerCase() : p;
}

/**
 * Builds `trackedBase` + the untracked, non-ignored files as one commit, through a temporary
 * index (`GIT_INDEX_FILE`) under the repo's git dir. Returns `null` (caller keeps the tracked-only
 * base) when there is nothing untracked, a size guard trips, or any git step fails. Never writes
 * the user's index, stash list, refs or files; the temporary index is always deleted.
 */
async function snapshotWithUntracked(input: {
  readonly route: GitRoute;
  readonly trackedBase: string;
  readonly runner: GitCommandRunner;
  readonly maxFiles: number;
  readonly maxBytes: number;
  readonly log: (message: string) => void;
}): Promise<string | null> {
  const { route, runner, log } = input;
  const run = (
    argv: readonly string[],
    options?: { readonly stdin?: string; readonly env?: Readonly<Record<string, string>> },
  ): Promise<GitCommandOutput> =>
    runner(argv, options).catch((err: unknown) => ({
      exitCode: 1,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
    }));
  const gitBin = route.command[0] ?? 'git';

  const top = await run([...toProcessArgv(route), 'rev-parse', '--show-toplevel']);
  const topDir = top.exitCode === 0 ? (top.stdout.trim().split(/\r?\n/)[0]?.trim() ?? '') : '';
  if (!topDir) {
    log('untracked snapshot skipped: rev-parse --show-toplevel failed');
    return null;
  }
  const topRoute: GitRoute = { ...route, command: [gitBin, '-C', topDir] };
  const topGit = toProcessArgv(topRoute);

  const listed = await run([...topGit, 'ls-files', '--others', '--exclude-standard', '-z']);
  if (listed.exitCode !== 0) {
    log('untracked snapshot skipped: ls-files --others failed');
    return null;
  }
  // A trailing `/` is an untracked nested repository: never snapshot it (it would become a gitlink).
  const untracked = listed.stdout.split('\0').filter((p) => p.length > 0 && !p.endsWith('/'));
  if (untracked.length === 0) return null;
  if (untracked.length > input.maxFiles) {
    log(
      `untracked snapshot skipped: ${untracked.length} untracked files exceed ${input.maxFiles}; using tracked-only base`,
    );
    return null;
  }
  // Byte guard before hashing anything into the object store. Host-side `lstat` (UNC for WSL);
  // an unreadable entry counts as 0 bytes (git will read it, or skip a vanished file).
  const hostTop =
    route.env === 'wsl'
      ? `\\\\wsl.localhost\\${route.distro}${topDir.replace(/\//g, '\\')}`
      : topDir;
  let bytes = 0;
  for (const rel of untracked) {
    try {
      bytes += lstatSync(join(hostTop, rel)).size;
    } catch {
      // ignore
    }
    if (bytes > input.maxBytes) {
      log(
        `untracked snapshot skipped: untracked files exceed ${input.maxBytes} bytes; using tracked-only base`,
      );
      return null;
    }
  }

  const gitDirRes = await run([...topGit, 'rev-parse', '--absolute-git-dir']);
  const gitDir =
    gitDirRes.exitCode === 0 ? (gitDirRes.stdout.trim().split(/\r?\n/)[0]?.trim() ?? '') : '';
  if (!gitDir) {
    log('untracked snapshot skipped: rev-parse --absolute-git-dir failed');
    return null;
  }
  const tmpIndex = `${gitDir.replace(/[/\\]+$/, '')}/usagii-snapshot-${randomUUID()}.index`;
  // Windows: env on the runner. WSL: `env GIT_INDEX_FILE=<linux path> git ...` inside the distro
  // (Windows-side env would need WSLENV and path translation).
  const indexed = (args: readonly string[], stdin?: string): Promise<GitCommandOutput> =>
    route.env === 'wsl'
      ? run(
          [
            ...toProcessArgv({
              ...topRoute,
              command: ['env', `GIT_INDEX_FILE=${tmpIndex}`, ...topRoute.command],
            }),
            ...args,
          ],
          stdin !== undefined ? { stdin } : undefined,
        )
      : run([...topGit, ...args], {
          ...(stdin !== undefined ? { stdin } : {}),
          env: { GIT_INDEX_FILE: tmpIndex },
        });

  // Safety probe before any index write: git must resolve its index to the temp file, else a
  // runner that drops `env` would make `read-tree` overwrite the user's real index.
  const probe = await indexed(['rev-parse', '--git-path', 'index']);
  const windows = route.env !== 'wsl';
  if (
    probe.exitCode !== 0 ||
    normalizeGitPathForCompare(probe.stdout.split(/\r?\n/)[0] ?? '', windows) !==
      normalizeGitPathForCompare(tmpIndex, windows)
  ) {
    log('untracked snapshot skipped: git runner did not honour GIT_INDEX_FILE');
    return null;
  }

  try {
    const readTree = await indexed(['read-tree', input.trackedBase]);
    if (readTree.exitCode !== 0) {
      log('untracked snapshot failed at read-tree; using tracked-only base');
      return null;
    }
    const added = await indexed(
      ['--literal-pathspecs', 'add', '--pathspec-from-file=-', '--pathspec-file-nul'],
      untracked.join('\0'),
    );
    if (added.exitCode !== 0) {
      log('untracked snapshot failed at add; using tracked-only base');
      return null;
    }
    const tree = await indexed(['write-tree']);
    const treeOid = tree.exitCode === 0 ? firstOid(tree.stdout) : null;
    if (!treeOid) {
      log('untracked snapshot failed at write-tree; using tracked-only base');
      return null;
    }
    const commit = await run([
      ...topGit,
      '-c',
      'user.name=usagii',
      '-c',
      'user.email=usagii@localhost',
      'commit-tree',
      '--no-gpg-sign',
      treeOid,
      '-p',
      'HEAD',
      '-m',
      SNAPSHOT_COMMIT_MESSAGE,
    ]);
    const commitOid = commit.exitCode === 0 ? firstOid(commit.stdout) : null;
    if (!commitOid) {
      log('untracked snapshot failed at commit-tree; using tracked-only base');
      return null;
    }
    return commitOid;
  } finally {
    if (route.env === 'wsl') {
      await run(
        toProcessArgv({ env: 'wsl', distro: route.distro, command: ['rm', '-f', tmpIndex] }),
      );
    } else {
      try {
        rmSync(tmpIndex, { force: true });
      } catch {
        log('untracked snapshot: could not delete the temporary index');
      }
    }
  }
}

/**
 * @primitive snapshotWorkingTreeBase
 * @invariants Returns the oid of a snapshot of the repo's current working tree, used as a subagent
 * worker's worktree base. First the tracked-only base: `git stash create` (index + tracked edits),
 * else `HEAD` on a clean tree. Then, when the repo has untracked, non-ignored files
 * (`ls-files --others --exclude-standard`, so `.gitignore` is respected; nested repos skipped), it
 * builds `read-tree <tracked base>` + `add` of those files + `write-tree` + `commit-tree -p HEAD`
 * in a temporary index (`GIT_INDEX_FILE=<git-dir>/usagii-snapshot-<uuid>.index`, deleted in
 * `finally`) and returns that commit. The user's index, stash list, refs, HEAD and files are never
 * written. A probe (`rev-parse --git-path index`) confirms the runner honours `GIT_INDEX_FILE`
 * before any index write. Windows routes pass the env through the runner's `env` option; WSL routes
 * run `env GIT_INDEX_FILE=<linux path> git ...` inside the distro. Over
 * `maxUntrackedFiles` (default `SNAPSHOT_UNTRACKED_MAX_FILES` = 5000) or `maxUntrackedBytes`
 * (default `SNAPSHOT_UNTRACKED_MAX_BYTES` = 50 MB), or on any failure of the untracked step, it
 * logs (reason only, never file contents) and returns the tracked-only base. Argv-only through
 * `resolveGit` / `toProcessArgv`. Throws `ParallelWorktreeError('git_worktree_failed')` only when
 * neither `stash create` nor `HEAD` resolves.
 * @consumers `DurableChatService` (base of a subagent write worker's worktree),
 * `packages/engine/test/subagent-worktree-merge.integration.test.ts`,
 * `packages/engine/test/subagent-worktree-snapshot.integration.test.ts`
 */
export async function snapshotWorkingTreeBase(input: {
  readonly repoPath: string;
  readonly distro?: string;
  readonly runner?: GitCommandRunner;
  readonly maxUntrackedFiles?: number;
  readonly maxUntrackedBytes?: number;
  /** Diagnostic sink for fallbacks (reasons only). Defaults to `console.warn`. */
  readonly log?: (message: string) => void;
}): Promise<string> {
  const route = resolveGit(input.repoPath, input.distro);
  const runner = input.runner ?? defaultGitRunner;
  const log = input.log ?? ((message: string) => console.warn(`[subagent-snapshot] ${message}`));
  const trackedBase = await snapshotTrackedBase(toProcessArgv(route), runner);
  try {
    const withUntracked = await snapshotWithUntracked({
      route,
      trackedBase,
      runner,
      maxFiles: input.maxUntrackedFiles ?? SNAPSHOT_UNTRACKED_MAX_FILES,
      maxBytes: input.maxUntrackedBytes ?? SNAPSHOT_UNTRACKED_MAX_BYTES,
      log,
    });
    return withUntracked ?? trackedBase;
  } catch (err) {
    log(
      `untracked snapshot failed (${err instanceof Error ? err.name : 'error'}); using tracked-only base`,
    );
    return trackedBase;
  }
}

export interface SubagentWorktreeMergeResult {
  /** `applied`: the parent received the patch; `no_changes`: nothing to apply; `kept`: nothing applied, keep the worktree + branch. */
  readonly status: 'applied' | 'no_changes' | 'kept';
  /** Repo-relative (`/`-separated) paths the worker changed vs the base. */
  readonly changedFiles: readonly string[];
  readonly reason?: 'outside_claims' | 'apply_failed' | 'git_failed';
  readonly outsideClaims?: readonly string[];
  readonly detail?: string;
}

function normalizeRelPath(path: string, caseInsensitive: boolean): string {
  const normalized = posix
    .normalize(path.replace(/\\/g, '/'))
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/+$/, '');
  const canonical = normalized === '.' ? '' : normalized;
  return caseInsensitive ? canonical.toLowerCase() : canonical;
}

/**
 * @primitive listSubagentWorktreeChanges
 * @invariants Repo-relative (`/`-separated) paths a worker changed vs `baseOid`, computed exactly
 * like the merge-back (`git add -A` in the worker worktree, then `git diff --cached --no-renames
 * --name-only -z <baseOid>`), so it includes files written by shell commands. Returns `null` on any
 * git failure (callers then fall back to tool-reported paths). Never throws; argv only, WSL-aware.
 * @consumers `DurableChatService` (end-of-turn `onFileMutated` set before merge-back)
 */
export async function listSubagentWorktreeChanges(input: {
  readonly worktreePath: string;
  readonly baseOid: string;
  readonly distro?: string;
  readonly runner?: GitCommandRunner;
}): Promise<readonly string[] | null> {
  const runner = input.runner ?? defaultGitRunner;
  try {
    const wtGit = toProcessArgv(resolveGit(input.worktreePath, input.distro));
    const added = await runner([...wtGit, 'add', '-A']);
    if (added.exitCode !== 0) return null;
    const names = await runner([
      ...wtGit,
      'diff',
      '--cached',
      '--no-renames',
      '--name-only',
      '-z',
      input.baseOid,
    ]);
    if (names.exitCode !== 0) return null;
    return names.stdout
      .split('\0')
      .map((p) => normalizeRelPath(p, false))
      .filter((p) => p !== '');
  } catch {
    return null;
  }
}

/**
 * @primitive mergeSubagentWorktree
 * @invariants Brings a finished write worker's edits back into the parent worktree, all or nothing:
 * `git add -A` in the worker worktree, then `git diff --cached --no-renames <baseOid>` (names, then
 * `--binary --full-index` patch restricted to the changed files). Any changed file not covered by
 * `claimFilePaths` (exact path or directory prefix) => `kept` / `outside_claims` and nothing is
 * applied. Otherwise the patch goes to the parent via stdin: `git apply --check -` then
 * `git apply -` (atomic, working tree only). `--3way` is deliberately not used: it implies
 * `--index` and refuses parents whose claimed files have unstaged edits (exactly the case when the
 * base is a `stash create` snapshot), and on conflict it would leave markers behind. Any git
 * failure => `kept`. Never throws; never touches the parent index. Argv only, WSL-aware.
 * @consumers `DurableChatService` (subagent `workspaceMode === 'worktree'` write workers),
 * `packages/engine/test/subagent-worktree-merge.integration.test.ts`
 */
export async function mergeSubagentWorktree(input: {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly baseOid: string;
  readonly claimFilePaths: readonly string[];
  readonly distro?: string;
  readonly runner?: GitCommandRunner;
}): Promise<SubagentWorktreeMergeResult> {
  const runner = input.runner ?? defaultGitRunner;
  const run = (argv: readonly string[], stdin?: string): Promise<GitCommandOutput> =>
    runner(argv, stdin !== undefined ? { stdin } : undefined).catch((err: unknown) => ({
      exitCode: 1,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
    }));
  let wtGit: string[];
  let parentGit: string[];
  let caseInsensitive = false;
  try {
    const wtSpec: GitRoute = resolveGit(input.worktreePath, input.distro);
    caseInsensitive = wtSpec.env !== 'wsl' && process.platform === 'win32';
    wtGit = toProcessArgv(wtSpec);
    parentGit = toProcessArgv(resolveGit(input.repoPath, input.distro));
  } catch (err) {
    return {
      status: 'kept',
      changedFiles: [],
      reason: 'git_failed',
      detail: err instanceof Error ? err.message : String(err),
    };
  }

  const added = await run([...wtGit, 'add', '-A']);
  if (added.exitCode !== 0) {
    return { status: 'kept', changedFiles: [], reason: 'git_failed', detail: added.stderr.trim() };
  }
  const names = await run([
    ...wtGit,
    'diff',
    '--cached',
    '--no-renames',
    '--name-only',
    '-z',
    input.baseOid,
  ]);
  if (names.exitCode !== 0) {
    return { status: 'kept', changedFiles: [], reason: 'git_failed', detail: names.stderr.trim() };
  }
  const changedFiles = names.stdout.split('\0').filter((p) => p.length > 0);
  if (changedFiles.length === 0) return { status: 'no_changes', changedFiles };

  const claims = input.claimFilePaths
    .map((c) => normalizeRelPath(c.trim(), caseInsensitive))
    .filter((c) => c.length > 0);
  const outsideClaims = changedFiles.filter((file) => {
    const comparable = normalizeRelPath(file, caseInsensitive);
    return !claims.some((claim) => comparable === claim || comparable.startsWith(`${claim}/`));
  });
  if (outsideClaims.length > 0) {
    return { status: 'kept', changedFiles, reason: 'outside_claims', outsideClaims };
  }

  const patch = await run([
    ...wtGit,
    'diff',
    '--cached',
    '--no-renames',
    '--binary',
    '--full-index',
    input.baseOid,
    '--',
    ...changedFiles,
  ]);
  if (patch.exitCode !== 0 || patch.stdout.length === 0) {
    return {
      status: 'kept',
      changedFiles,
      reason: 'git_failed',
      detail: patch.stderr.trim() || 'empty patch',
    };
  }
  const check = await run([...parentGit, 'apply', '--check', '-'], patch.stdout);
  if (check.exitCode !== 0) {
    return { status: 'kept', changedFiles, reason: 'apply_failed', detail: check.stderr.trim() };
  }
  const applied = await run([...parentGit, 'apply', '-'], patch.stdout);
  if (applied.exitCode !== 0) {
    return { status: 'kept', changedFiles, reason: 'apply_failed', detail: applied.stderr.trim() };
  }
  return { status: 'applied', changedFiles };
}
