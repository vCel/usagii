/**
 * Runs every named package script in order, always to completion, and exits non-zero if any failed, so a
 * failure in one test suite cannot hide a regression in another. Usage: `bun run scripts/run-all.ts a b c`.
 */
async function run(script: string): Promise<number> {
  const proc = Bun.spawn(['bun', 'run', script], { stdio: ['inherit', 'inherit', 'inherit'] });
  return await proc.exited;
}

if (import.meta.main) {
  const scripts = process.argv.slice(2);
  if (scripts.length === 0) {
    console.error('usage: bun run scripts/run-all.ts <script> [<script> ...]');
    process.exit(2);
  }
  let failed = false;
  for (const script of scripts) {
    const code = await run(script);
    failed ||= code !== 0;
  }
  process.exit(failed ? 1 : 0);
}
