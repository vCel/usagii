import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

test('compiled Windows GenUI parser runs outside repository node_modules', () => {
  expect(process.platform).toBe('win32');
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const fixture = resolve(root, 'packages/engine/test/fixtures/genui-sidecar-probe.ts');
  expect(existsSync(fixture)).toBe(true);
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) throw new Error('LOCALAPPDATA required for isolated Windows probe');
  const approvedTemp = join(localAppData, 'Temp', 'opencode');
  // Only exists on machines that already ran opencode; a clean (CI) profile has no such folder.
  mkdirSync(approvedTemp, { recursive: true });
  const temporary = mkdtempSync(join(approvedTemp, 'genui-packaging-'));
  try {
    const emptyCwd = join(temporary, 'empty');
    mkdirSync(emptyCwd);
    const exe = join(temporary, 'genui-probe.exe');
    const build = spawnSync(
      process.execPath,
      ['build', '--compile', '--target=bun-windows-x64', fixture, '--outfile', exe],
      { cwd: root, encoding: 'utf8', timeout: 60_000 },
    );
    if (build.status !== 0)
      throw new Error(`Probe build failed:\n${build.stderr}\n${build.stdout}`);
    const run = spawnSync(exe, [], {
      cwd: emptyCwd,
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, NODE_PATH: '' },
    });
    if (run.status !== 0) throw new Error(`Isolated probe failed:\n${run.stderr}\n${run.stdout}`);
    const proof = JSON.parse(run.stdout);
    expect(proof.ok).toBe(true);
    expect(proof.elapsedMs).toBeLessThan(10);
    expect(proof.frontierTokens).toBeLessThanOrEqual(360);
    expect(proof.guidedTokens).toBeLessThanOrEqual(360);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 90_000);
