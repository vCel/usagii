import type { GitExecFn } from '../../src/git/service';

const INHERITED_GIT_REPO_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_SUPER_PREFIX',
  'GIT_PREFIX',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
] as const;

/**
 * Returns a copy of `process.env` with inherited Git repository overrides stripped, then merges
 * any intentional per-call overrides (such as a temporary `GIT_INDEX_FILE`).
 */
export function isolatedGitEnv(
  overrides?: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of INHERITED_GIT_REPO_VARS) {
    delete env[key];
  }
  if (overrides) {
    for (const [k, v] of Object.entries(overrides)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  return env;
}

/** Runs `git -C <cwd> ...args` isolated from any inherited developer checkout env vars. */
export function runIsolatedGit(cwd: string, ...args: string[]): string {
  const res = Bun.spawnSync(['git', '-C', cwd, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: isolatedGitEnv(),
  });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr.toString()}`);
  return res.stdout.toString();
}

/** Native `GitExecFn` isolated from inherited repo overrides while honouring explicit `options.env`. */
export const isolatedNativeGitExec: GitExecFn = async (argv, options = {}) => {
  const proc = Bun.spawn([...argv], {
    stdin: options.stdin !== undefined ? new TextEncoder().encode(options.stdin) : 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: isolatedGitEnv(options.env),
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
};
