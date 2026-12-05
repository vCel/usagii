import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const IGNORED = new Set(['node_modules', 'coverage']);

/** Visible directories directly under `path` (dot-folders and generated folders excluded). */
function folders(path: string): string[] {
  return readdirSync(path, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !IGNORED.has(d.name))
    .map((d) => d.name);
}

function architectureMap(): string {
  return readFileSync(join(root, 'ARCHITECTURE.md'), 'utf8');
}

test('ARCHITECTURE.md lists every top-level folder', () => {
  const map = architectureMap();
  for (const name of folders(root)) {
    expect(map).toContain(`\`${name}/\``);
  }
});

test('ARCHITECTURE.md lists every workspace package', () => {
  const map = architectureMap();
  for (const name of folders(join(root, 'packages'))) {
    expect(map).toContain(`\`packages/${name}/\``);
  }
});
