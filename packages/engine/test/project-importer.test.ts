import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectRecordSchema } from '@usagii/shared';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createProjectStore } from '../src/db/project-store';
import { importExternalProjects } from '../src/import/project-importer';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('ProjectImporter (~/.claude & ~/.codex -> bun:sqlite WAL)', () => {
  test('imports projects and threads idempotently while ignoring credential files', async () => {
    const root = makeTempDir('usagii-import-');
    const claudeDir = join(root, '.claude');
    const codexDir = join(root, '.codex');
    const claudeProj = join(claudeDir, 'projects', 'demo-app');
    const codexSess = join(codexDir, 'sessions', '2026', '12');

    mkdirSync(claudeProj, { recursive: true });
    mkdirSync(codexSess, { recursive: true });

    // Decoy credential files that must NEVER be imported
    writeFileSync(join(claudeDir, '.credentials.json'), '{"oauthToken":"secret"}', 'utf8');
    writeFileSync(join(codexDir, 'auth.json'), '{"OPENAI_API_KEY":"sk-secret"}', 'utf8');

    const repoA = join(root, 'repo-a');
    const repoB = join(root, 'repo-b');

    writeFileSync(
      join(claudeProj, 'sess-1.jsonl'),
      [
        JSON.stringify({
          type: 'user',
          cwd: repoA,
          sessionId: 'c-sess-1',
          content: 'Fix auth bug',
        }),
        JSON.stringify({
          type: 'assistant',
          cwd: repoA,
          sessionId: 'c-sess-1',
          content: 'Patched auth.ts',
        }),
      ].join('\n'),
      'utf8',
    );

    writeFileSync(
      join(codexSess, 'rollout-1.jsonl'),
      [
        JSON.stringify({ role: 'user', cwd: repoB, sessionId: 'x-sess-1', content: 'Add tests' }),
        JSON.stringify({
          role: 'assistant',
          cwd: repoB,
          sessionId: 'x-sess-1',
          content: 'Added unit tests',
        }),
      ].join('\n'),
      'utf8',
    );

    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS);

    const first = await importExternalProjects({
      db,
      principalId: 'principal-test',
      claudeDir,
      codexDir,
      now: () => 1_700_000_000_000,
    });

    expect(first.projectsImported).toBe(2);
    expect(first.threadsImported).toBe(2);
    expect(first.turnsImported).toBe(2);

    const projects = createProjectStore(db, () => 1_700_000_000_000).listProjects();
    expect(projects.length).toBe(2);

    const threads = db.query<{ c: number }, []>('SELECT count(*) AS c FROM thread').get();
    expect(threads?.c).toBe(2);

    // Repeat run must be strictly idempotent
    const second = await importExternalProjects({
      db,
      principalId: 'principal-test',
      claudeDir,
      codexDir,
      now: () => 1_700_000_000_001,
    });

    expect(second.projectsImported).toBe(0);
    expect(second.threadsImported).toBe(0);
    expect(second.turnsImported).toBe(0);
    expect(second.skippedDuplicates).toBeGreaterThanOrEqual(4);
    db.close();
  });

  test('parses nested Codex session_meta/response_item rollouts, preserves dirs named *token*, and rejects relative projectPaths', async () => {
    const root = makeTempDir('usagii-import-codex-');
    const claudeDir = join(root, '.claude');
    const codexDir = join(root, '.codex');
    const claudeTokenizerProj = join(claudeDir, 'projects', 'C--my-tokenizer');
    const codexSess = join(codexDir, 'sessions', '2026', '12');

    mkdirSync(claudeTokenizerProj, { recursive: true });
    mkdirSync(codexSess, { recursive: true });

    const repoTokenizer = join(root, 'my-tokenizer');
    const repoCodex = join(root, 'codex-real');

    writeFileSync(
      join(claudeTokenizerProj, 'sess-tok.jsonl'),
      [
        JSON.stringify({
          type: 'user',
          cwd: repoTokenizer,
          sessionId: 'tok-1',
          content: 'Optimize BPE',
        }),
        JSON.stringify({
          type: 'assistant',
          cwd: repoTokenizer,
          sessionId: 'tok-1',
          content: 'Done',
        }),
      ].join('\n'),
      'utf8',
    );

    // Real Codex rollout format: session_meta + response_item with payload.role & payload.content
    writeFileSync(
      join(codexSess, 'rollout-real.jsonl'),
      [
        JSON.stringify({
          type: 'session_meta',
          payload: { id: 'codex-real-1', cwd: repoCodex },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            role: 'user',
            content: [{ type: 'input_text', text: 'Refactor parser' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Refactored parser.ts' }],
          },
        }),
      ].join('\n'),
      'utf8',
    );

    // Invalid relative cwd should be ignored
    writeFileSync(
      join(codexSess, 'rollout-bad.jsonl'),
      JSON.stringify({ role: 'user', cwd: '../escape', sessionId: 'bad-1', content: 'No' }),
      'utf8',
    );

    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS);

    const summary = await importExternalProjects({
      db,
      principalId: 'principal-test',
      claudeDir,
      codexDir,
      now: () => 1_700_000_000_000,
    });

    expect(summary.projectsImported).toBe(2);
    expect(summary.threadsImported).toBe(2);
    expect(summary.turnsImported).toBe(2);
    db.close();
  });

  test('clamps imported project names to 128 UTF-8 bytes so project.list protocol accepts them', async () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-import-utf8-'));
    tempDirs.push(root);
    const claudeDir = join(root, '.claude');
    const claudeProj = join(claudeDir, 'projects', 'cjk-proj');
    mkdirSync(claudeProj, { recursive: true });

    const longCjkDir = `C:\\work\\${'界'.repeat(60)}`;
    writeFileSync(
      join(claudeProj, 'sess.jsonl'),
      JSON.stringify({
        role: 'user',
        cwd: longCjkDir,
        sessionId: 'cjk-sess-1',
        content: 'hello',
      }),
      'utf8',
    );

    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS);

    const summary = await importExternalProjects({
      db,
      principalId: 'principal-test',
      claudeDir,
      codexDir: join(root, '.codex-empty'),
      now: () => 1_700_000_000_000,
    });

    expect(summary.projectsImported).toBe(1);
    const projects = createProjectStore(db, () => 1_700_000_000_000).listProjects();
    expect(projects).toHaveLength(1);
    const first = projects[0];
    expect(first).toBeDefined();
    expect(Buffer.byteLength(first?.name ?? '', 'utf8')).toBeLessThanOrEqual(128);
    expect(projectRecordSchema.safeParse(first).success).toBe(true);
    db.close();
  });
});
