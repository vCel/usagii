import { existsSync } from 'node:fs';

/** Files Biome handles that the working tree changed relative to HEAD (staged, unstaged, untracked). */
const BIOME_FILE_RE = /\.(?:[cm]?[jt]sx?|jsonc?|css)$/;

function gitLines(args: readonly string[]): string[] {
  const result = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString()}`);
  }
  return result.stdout
    .toString()
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function changedBiomeFiles(): string[] {
  const tracked = gitLines(['diff', '--name-only', '--diff-filter=ACMR', 'HEAD']);
  const untracked = gitLines(['ls-files', '--others', '--exclude-standard']);
  return [...new Set([...tracked, ...untracked])].filter(
    (file) => BIOME_FILE_RE.test(file) && existsSync(file),
  );
}

async function run(cmd: readonly string[]): Promise<number> {
  const proc = Bun.spawn([...cmd], { stdio: ['inherit', 'inherit', 'inherit'] });
  return await proc.exited;
}

/**
 * Pre-commit inner loop: `biome check --write` on the changed files only (never the whole repo), then the
 * tests affected by the changes in both suites. Every step runs; the exit code is non-zero if any failed.
 */
if (import.meta.main) {
  let failed = false;
  const files = changedBiomeFiles();
  if (files.length > 0) {
    const code = await run([
      'bunx',
      'biome',
      'check',
      '--write',
      '--no-errors-on-unmatched',
      ...files,
    ]);
    failed ||= code !== 0;
  }
  for (const script of ['test:changed', 'test:integration:changed']) {
    const code = await run(['bun', 'run', script]);
    failed ||= code !== 0;
  }
  process.exit(failed ? 1 : 0);
}
