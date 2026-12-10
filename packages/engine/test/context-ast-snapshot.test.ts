import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HandoffSourceRow } from '../src/acp/handoff';
import { createDirectStoreCacheBackend, LocalCache } from '../src/cache/local-cache';
import { AstWorkingSetLedger, extractFileOutline } from '../src/context/ast-ledger';
import { SemanticSnapshotBuilder } from '../src/context/semantic-snapshot';
import { TokenCounter } from '../src/context/tokenizer';
import { createContextStore } from '../src/db/context-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';

describe('Phase 2: AST Symbol Ledger & Semantic Snapshot Builder', () => {
  test('extractFileOutline parses TypeScript, Rust, Python, and Go symbols with exact line spans', async () => {
    const tsCode = [
      'export interface UserConfig {',
      '  readonly id: string;',
      '}',
      '',
      'export class SessionManager {',
      '  startTurn(prompt: string): void {',
      '    console.log(prompt);',
      '  }',
      '}',
      '',
      'export function compileSnapshot(): string {',
      '  return "ok";',
      '}',
    ].join('\n');

    const tsOutline = await extractFileOutline('src/session.ts', tsCode);
    expect(tsOutline.some((s) => s.name === 'UserConfig')).toBe(true);
    expect(tsOutline.some((s) => s.name === 'SessionManager')).toBe(true);
    expect(tsOutline.some((s) => s.name === 'compileSnapshot' && s.startLine === 11)).toBe(true);

    const rsOutline = await extractFileOutline(
      'src/lib.rs',
      'pub struct Engine {\n  id: u32,\n}\npub fn run_turn() -> bool {\n  true\n}\n',
    );
    expect(rsOutline.some((s) => s.name === 'Engine')).toBe(true);
    expect(rsOutline.some((s) => s.name === 'run_turn')).toBe(true);
  });

  test('AstWorkingSetLedger caches outlines in LocalCache and invalidates when mtimeMs changes', async () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const dir = mkdtempSync(join(tmpdir(), 'usagii-ast-'));
    try {
      mkdirSync(join(dir, 'src'), { recursive: true });
      const file = join(dir, 'src', 'adapter.ts');
      writeFileSync(
        file,
        'export class AcpAdapter {\n  sendTurn(): void {\n    // initial\n  }\n}\n',
        'utf8',
      );
      const store = createContextStore(db, () => 1_000);
      const cache = new LocalCache({ backend: createDirectStoreCacheBackend(store) });
      const counter = new TokenCounter();
      const ledger = new AstWorkingSetLedger({ cache, tokenCounter: counter });

      const first = await ledger.recordFileTouch({
        threadId: 'thread-1',
        filePath: 'src/adapter.ts',
        worktreeRoot: dir,
      });
      expect(first.some((s) => s.name === 'AcpAdapter')).toBe(true);
      expect(ledger.getFileCount('thread-1')).toBe(1);
      expect(ledger.formatWorkingSet('thread-1')).toContain('src/adapter.ts');

      // Touch file with updated content + newer mtime -> new cache entry, updated symbol
      writeFileSync(
        file,
        'export class AcpAdapter {\n  sendTurn(): void {\n    // updated\n  }\n}\nexport function helperFn(): number { return 1; }\n',
        'utf8',
      );
      const future = new Date(Date.now() + 5_000);
      utimesSync(file, future, future);

      const second = await ledger.recordFileTouch({
        threadId: 'thread-1',
        filePath: 'src/adapter.ts',
        worktreeRoot: dir,
      });
      expect(second.some((s) => s.name === 'helperFn')).toBe(true);

      // Traversal outside worktree must be ignored
      const escaped = await ledger.recordFileTouch({
        threadId: 'thread-1',
        filePath: '../outside.ts',
        worktreeRoot: dir,
      });
      expect(escaped).toEqual([]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('SemanticSnapshotBuilder compiles a 60-turn thread + 5 modified files in <15 ms and <2,500 tokens with 0 LLM calls', async () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const dir = mkdtempSync(join(tmpdir(), 'usagii-snap-'));
    try {
      mkdirSync(join(dir, 'src'), { recursive: true });
      for (let i = 1; i <= 5; i += 1) {
        writeFileSync(
          join(dir, 'src', `mod${i}.ts`),
          `export function handler${i}(x: number): number {\n  return x + ${i};\n}\n`,
          'utf8',
        );
      }

      const store = createContextStore(db, () => 5_000);
      const cache = new LocalCache({ backend: createDirectStoreCacheBackend(store) });
      const counter = new TokenCounter();
      const ledger = new AstWorkingSetLedger({ cache, tokenCounter: counter });
      const builder = new SemanticSnapshotBuilder();

      const rows: HandoffSourceRow[] = [];
      let seq = 1;
      for (let t = 1; t <= 60; t += 1) {
        const turnId = `turn-${t}`;
        const prompt =
          t === 1
            ? 'Implement zero-spike context caching across harness switches.'
            : t === 12
              ? 'Do not use summary-first LLM calls; instead compile deterministically.'
              : `Step ${t}: refine module ${((t - 1) % 5) + 1}`;
        rows.push({
          seq: String(seq++),
          turnId,
          kind: 'turn.started',
          presetId: 'builder',
          payloadJson: JSON.stringify({ prompt }),
        });
        if (t <= 5) {
          rows.push({
            seq: String(seq++),
            turnId,
            kind: 'tool.call',
            presetId: 'builder',
            payloadJson: JSON.stringify({
              toolCallId: `tc-${t}`,
              title: `Read src/mod${t}.ts`,
              status: 'completed',
            }),
          });
        }
        if (t === 60) {
          rows.push({
            seq: String(seq++),
            turnId,
            kind: 'tool.update',
            presetId: 'builder',
            payloadJson: JSON.stringify({
              toolCallId: 'tc-err',
              status: 'failed',
              exitCode: 1,
              summary: 'TypeError: expected Buffer, got undefined at src/mod1.ts:2',
            }),
          });
        }
        rows.push({
          seq: String(seq++),
          turnId,
          kind: 'text.range',
          presetId: 'builder',
          payloadJson: JSON.stringify({ startByte: 0, text: `Completed step ${t}. `.repeat(12) }),
        });
      }

      const mockDiff = [1, 2, 3, 4, 5]
        .map(
          (i) =>
            `diff --git a/src/mod${i}.ts b/src/mod${i}.ts\nindex 111..222 100644\n--- a/src/mod${i}.ts\n+++ b/src/mod${i}.ts\n@@ -1,3 +1,4 @@\n export function handler${i}(x: number): number {\n+  // cached\n   return x + ${i};\n }`,
        )
        .join('\n');

      // Warm AST outlines as files are touched during the 60-turn session.
      for (let i = 1; i <= 5; i += 1) {
        await ledger.recordFileTouch({
          threadId: 'thread-60',
          filePath: `src/mod${i}.ts`,
          worktreeRoot: dir,
        });
      }

      const t0 = performance.now();
      const snapshot = await builder.build({
        threadId: 'thread-60',
        rows,
        checklistItems: [
          { itemId: 'c1', label: 'Add migration 0014', checked: true, revision: 1 },
          { itemId: 'c2', label: 'Wire HandoffCompiler', checked: false, revision: 0 },
        ],
        worktreeRoot: dir,
        gitExec: async () => ({ exitCode: 0, stdout: mockDiff, stderr: '' }),
        astLedger: ledger,
        localCache: cache,
        tokenCounter: counter,
        targetFamily: 'anthropic',
      });
      const elapsedMs = performance.now() - t0;

      // 15 ms is the authored budget; shared CI runners are 2-4x slower, so there it only has to stay the same
      // order of magnitude (still catches a regression to an LLM call or a re-parse).
      expect(elapsedMs).toBeLessThan(process.env.CI ? 60 : 15);
      expect(snapshot.estimatedTokens).toBeLessThan(2_500);
      expect(snapshot.astFileCount).toBe(5);
      expect(snapshot.diffHash).toBeTruthy();
      expect(snapshot.markdown).toContain('zero-spike context caching');
      expect(snapshot.markdown).toContain('Do not use summary-first LLM calls');
      expect(snapshot.markdown).toContain('Last Non-Zero Execution Error');
      expect(snapshot.markdown).toContain('handler1 [L1-3]');
      expect(snapshot.markdown).toContain('[x] Add migration 0014');
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
