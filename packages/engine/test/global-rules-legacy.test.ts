import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readGlobalRulesText } from '../src/turns/durable-chat';

const homes: string[] = [];

function makeHome(files: Record<string, string>): string {
  const home = mkdtempSync(join(tmpdir(), 'usagii-global-rules-'));
  homes.push(home);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), content);
  }
  return home;
}

afterEach(() => {
  while (homes.length > 0) {
    const home = homes.pop();
    if (home) rmSync(home, { recursive: true, force: true });
  }
});

describe('readGlobalRulesText', () => {
  test('prefers ~/.usagii when the file exists', async () => {
    const home = makeHome({ '.usagii/AGENTS.md': 'new', '.uraura/AGENTS.md': 'old' });
    expect(await readGlobalRulesText('AGENTS.md', 1024, home)).toBe('new');
  });

  test('falls back to ~/.uraura when the ~/.usagii file is missing', async () => {
    const home = makeHome({
      '.uraura/AGENTS.md': 'old',
      '.uraura/harnesses/codex/AGENTS.md': 'old-harness',
    });
    expect(await readGlobalRulesText('AGENTS.md', 1024, home)).toBe('old');
    expect(await readGlobalRulesText('harnesses/codex/AGENTS.md', 1024, home)).toBe('old-harness');
  });

  test('an oversized ~/.usagii file still wins over the legacy file', async () => {
    const home = makeHome({ '.usagii/AGENTS.md': 'x'.repeat(2048), '.uraura/AGENTS.md': 'old' });
    expect(await readGlobalRulesText('AGENTS.md', 1024, home)).toBe('');
  });

  test('falls back to ~/.uraura when the ~/.usagii entry is a directory', async () => {
    const home = makeHome({ '.uraura/AGENTS.md': 'old' });
    mkdirSync(join(home, '.usagii', 'AGENTS.md'), { recursive: true });
    expect(await readGlobalRulesText('AGENTS.md', 1024, home)).toBe('old');
  });

  test('falls back to ~/.uraura when ~/.usagii itself is missing or a file', async () => {
    const home = makeHome({ '.usagii': 'not a directory', '.uraura/AGENTS.md': 'old' });
    expect(await readGlobalRulesText('AGENTS.md', 1024, home)).toBe('old');
  });

  test('an oversized legacy file yields empty', async () => {
    const home = makeHome({ '.uraura/AGENTS.md': 'x'.repeat(2048) });
    expect(await readGlobalRulesText('AGENTS.md', 1024, home)).toBe('');
  });

  test('returns empty when neither exists', async () => {
    expect(await readGlobalRulesText('AGENTS.md', 1024, makeHome({}))).toBe('');
  });
});
