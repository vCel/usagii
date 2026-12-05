import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { DEFAULT_CONTEXT_SETTINGS } from '@usagii/shared';
import { createDirectStoreCacheBackend, LocalCache } from '../src/cache/local-cache';
import { inferProviderFamily, TokenCounter } from '../src/context/tokenizer';
import { createContextStore } from '../src/db/context-store';
import { currentSchemaVersion, runMigrations } from '../src/db/migrations';
import { m0014ContextAndCache } from '../src/db/migrations/0014-context-and-cache';
import { MIGRATIONS } from '../src/db/migrations/index';

describe('Phase 1: Migration 0014, TokenCounter & LocalCache', () => {
  test('migration 0014 creates strict tables, WITHOUT ROWID local_cache, preserves event_log, and rolls back cleanly', () => {
    const db = new Database(':memory:', { strict: true });
    expect(runMigrations(db, MIGRATIONS.slice(0, 14))).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
    ]);
    expect(currentSchemaVersion(db)).toBe(14);

    db.run(`INSERT INTO event_log (
      event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
      actor_id, preset_id, preset_version, idempotency_key, created_at
    ) VALUES (
      'ev-m14', 't-1', 'turn-1', 1, 'turn.started', 1, '{"prompt":"hi"}',
      'actor-1', 'builder', 1, 'idem-m14', 1700000000000
    )`);

    const store = createContextStore(db, () => 1_700_000_000_000);
    expect(store.getContextSettings()).toEqual(DEFAULT_CONTEXT_SETTINGS);

    const updated = store.updateContextSettings({
      switchReplayMode: 'full',
      switchBudgetTokens: 16_000,
      compactionThresholdTokens: 50_000,
      compactionModel: 'auto',
    });
    expect(updated.switchReplayMode).toBe('full');
    expect(store.getContextSettings().switchBudgetTokens).toBe(16_000);

    // Rollback drops only v14 tables and keeps event_log untouched.
    m0014ContextAndCache.down(db);
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name);
    expect(tables).not.toContain('local_cache');
    expect(tables).not.toContain('turn_token_usage');
    expect(tables).not.toContain('compaction_checkpoints');
    expect(tables).not.toContain('context_settings');
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM event_log').get()?.n).toBe(1);
    db.close();
  });

  test('LocalCache handles hit/miss, TTL expiration, savings accumulation, and LRU eviction above cap', async () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    let now = 1_000;
    const store = createContextStore(db, () => now);
    const cache = new LocalCache({
      backend: createDirectStoreCacheBackend(store),
      now: () => now,
      maxEntries: 5,
    });

    let computeCalls = 0;
    const first = await cache.getOrCompute({
      key: 'ast:a.ts:1:10',
      namespace: 'ast_outline',
      ttlMs: 500,
      estimateTokensSaved: () => 250,
      compute: () => {
        computeCalls += 1;
        return { symbols: ['foo'] };
      },
    });
    expect(first.hit).toBe(false);
    expect(computeCalls).toBe(1);

    now = 1_100;
    const second = await cache.getOrCompute({
      key: 'ast:a.ts:1:10',
      namespace: 'ast_outline',
      ttlMs: 500,
      estimateTokensSaved: () => 250,
      compute: () => {
        computeCalls += 1;
        return { symbols: ['bar'] };
      },
    });
    expect(second.hit).toBe(true);
    expect(second.value).toEqual({ symbols: ['foo'] });
    expect(computeCalls).toBe(1);

    // Expired entry recomputes on next read
    now = 1_600;
    const third = await cache.getOrCompute({
      key: 'ast:a.ts:1:10',
      namespace: 'ast_outline',
      ttlMs: 500,
      estimateTokensSaved: () => 100,
      compute: () => {
        computeCalls += 1;
        return { symbols: ['baz'] };
      },
    });
    expect(third.hit).toBe(false);
    expect(third.value).toEqual({ symbols: ['baz'] });
    expect(computeCalls).toBe(2);

    // LRU eviction above maxEntries = 5: keep k1 touched most recently, evict oldest
    for (let i = 1; i <= 5; i += 1) {
      now += 10;
      await cache.set(`k:${i}`, 'test_ns', { i }, { tokensSaved: 10 });
    }
    now += 10;
    expect(await cache.get<{ i: number }>('k:1')).toEqual({ i: 1 }); // touches k:1
    now += 10;
    await cache.set('k:6', 'test_ns', { i: 6 }, { tokensSaved: 10 });

    // Original ast:a.ts and k:2 (oldest untouched) were evicted; k:1 survived
    expect(await cache.get('k:2')).toBeUndefined();
    expect(await cache.get('k:1')).toEqual({ i: 1 });

    const stats = await cache.getStats();
    expect(stats.totalEntries).toBe(5);
    expect(stats.totalTokensSaved).toBeGreaterThan(0);

    await cache.clear('test_ns');
    expect((await cache.getStats()).totalEntries).toBe(0);
    db.close();
  });

  test('post-turn reconciliation replaces estimated token counts with exact API/ACP usage', () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const store = createContextStore(db, () => 2_000);

    const est = store.upsertTurnTokenUsage({
      turnId: 'turn-1',
      threadId: 'thread-1',
      inputTokens: 1_200,
      outputTokens: 0,
      isEstimated: true,
      providerFamily: 'anthropic',
    });
    expect(est.isEstimated).toBe(true);

    const exact = store.reconcileTurnTokenUsage({
      turnId: 'turn-1',
      threadId: 'thread-1',
      inputTokens: 1_142,
      outputTokens: 318,
      cacheReadTokens: 900,
      cacheWriteTokens: 242,
      providerFamily: 'anthropic',
    });
    expect(exact.isEstimated).toBe(false);
    expect(exact.inputTokens).toBe(1_142);
    expect(exact.outputTokens).toBe(318);
    expect(exact.cacheReadTokens).toBe(900);

    const rows = store.getThreadTokenUsage({ threadId: 'thread-1' });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.isEstimated).toBe(false);
    expect(rows[0]?.cacheWriteTokens).toBe(242);
    db.close();
  });

  test('TokenCounter counts o200k_base tokens, applies Anthropic symbol-density heuristic, and infers provider families', () => {
    const counter = new TokenCounter();
    const prose = 'Summarize our authentication architecture and list three risks.';
    const codeBlock =
      '```ts\nexport function parseEnvelope(raw: string): Record<string, unknown> { return JSON.parse(raw); }\n```';

    const openaiTokens = counter.countTokens(codeBlock, 'openai');
    const anthropicTokens = counter.countTokens(codeBlock, 'anthropic');
    expect(openaiTokens).toBeGreaterThan(5);
    expect(anthropicTokens).toBeGreaterThanOrEqual(openaiTokens);
    expect(counter.countMessages([{ role: 'user', content: prose }], 'openai')).toBeGreaterThan(5);

    expect(inferProviderFamily({ route: 'acp', harnessId: 'claude-code' })).toBe('anthropic');
    expect(inferProviderFamily({ route: 'openrouter', modelId: 'anthropic/claude-opus-4.5' })).toBe(
      'anthropic',
    );
    expect(inferProviderFamily({ route: 'openrouter', modelId: 'openai/gpt-5' })).toBe('openai');
    expect(inferProviderFamily({ route: 'acp', harnessId: 'gemini-cli' })).toBe('google');
    expect(inferProviderFamily({ route: 'acp', harnessId: 'astra' })).toBe('google');
    expect(inferProviderFamily({ route: 'fake' })).toBe('local');
  });
});
