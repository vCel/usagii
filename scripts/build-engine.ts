import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dir, '..');
const sourceDir = join(repoRoot, 'packages', 'engine', 'src');
const triple = 'x86_64-pc-windows-msvc';
const args = process.argv.slice(2);
const outfileIndex = args.indexOf('--outfile');
const requestedOutfile = args[outfileIndex + 1];
if (outfileIndex !== -1 && (!requestedOutfile || requestedOutfile.startsWith('--'))) {
  console.error('build-engine: --outfile requires a path');
  process.exit(1);
}
const outFile =
  outfileIndex === -1 || !requestedOutfile
    ? join(repoRoot, 'src-tauri', 'binaries', `usagii-engine-${triple}.exe`)
    : resolve(requestedOutfile);

mkdirSync(dirname(outFile), { recursive: true });
const buildStamp = randomUUID();

const build = Bun.spawnSync(
  [
    process.execPath,
    'build',
    '--compile',
    '--target=bun-windows-x64',
    '--windows-hide-console',
    '--define',
    'USAGII_STANDALONE=true',
    '--define',
    `USAGII_BUILD_ID=${JSON.stringify(buildStamp)}`,
    '--external',
    'playwright-core',
    './main.ts',
    './db/sqlite-worker.ts',
    '--outfile',
    outFile,
  ],
  { cwd: sourceDir, stdout: 'inherit', stderr: 'inherit' },
);
if (build.exitCode !== 0 || !existsSync(outFile)) {
  console.error(`build-engine: compile failed (exit ${build.exitCode})`);
  process.exit(build.exitCode || 1);
}

const probe = Bun.spawnSync([outFile, '--version'], { stdout: 'pipe', stderr: 'pipe' });
const version = new TextDecoder().decode(probe.stdout).trim();
if (probe.exitCode !== 0 || version.length === 0) {
  console.error(`build-engine: compiled binary failed --version check (exit ${probe.exitCode})`);
  process.exit(1);
}
// Cargo embeds the stamp next to the default sidecar; --outfile keeps isolated builds isolated.
writeFileSync(`${outFile}.build-stamp`, `${buildStamp}\n`);
console.log(`build-engine: wrote ${outFile} (version ${version}, build ${buildStamp})`);
