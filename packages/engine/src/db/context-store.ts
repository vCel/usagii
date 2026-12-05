import type { Database } from 'bun:sqlite';
import {
  type ContextCacheNamespaceStats,
  type ContextPin,
  ContextPinSchema,
  type ContextSettings,
  type ContextStats,
  contextSettingsSchema,
  DEFAULT_CONTEXT_SETTINGS,
  type SemanticSnapshot,
  SemanticSnapshotSchema,
} from '@usagii/shared';
import { type RecallThreadHistoryResult, recallThreadHistory } from '../tools/recall-history';

export interface TurnTokenUsageRecord {
  readonly turnId: string;
  readonly threadId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly isEstimated: boolean;
  readonly providerFamily: string | null;
  readonly updatedAt: number;
}

export interface CompactionCheckpointRecord {
  readonly id: string;
  readonly threadId: string;
  readonly upToTurnId: string;
  readonly upToEventId?: number | null;
  readonly summaryMd: string;
  readonly tokenCount: number;
  readonly sourceTokens: number;
  readonly modelUsed: string | null;
  readonly createdAt: number;
}

export interface CacheGetResult {
  readonly valueJson: string;
  readonly tokensSaved: number;
}

export interface ContextStore {
  listContextPins(input: { readonly threadId: string }): ContextPin[];
  saveContextPin(input: ContextPin): void;
  saveSemanticSnapshot(input: SemanticSnapshot): void;
  getSemanticSnapshot(input: {
    readonly threadId: string;
    readonly turnId: string;
  }): SemanticSnapshot | null;
  getContextSettings(): ContextSettings;
  updateContextSettings(settings: ContextSettings): ContextSettings;
  upsertTurnTokenUsage(input: {
    readonly turnId: string;
    readonly threadId: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens?: number;
    readonly cacheWriteTokens?: number;
    readonly isEstimated: boolean;
    readonly providerFamily?: string | null;
  }): TurnTokenUsageRecord;
  reconcileTurnTokenUsage(input: {
    readonly turnId: string;
    readonly threadId: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens?: number;
    readonly cacheWriteTokens?: number;
    readonly providerFamily?: string | null;
  }): TurnTokenUsageRecord;
  getThreadTokenUsage(input: { readonly threadId: string }): TurnTokenUsageRecord[];
  saveCompactionCheckpoint(input: {
    readonly id: string;
    readonly threadId: string;
    readonly upToTurnId: string;
    readonly upToEventId?: number | null;
    readonly summaryMd: string;
    readonly tokenCount: number;
    readonly sourceTokens: number;
    readonly modelUsed?: string | null;
    readonly snapshot?: SemanticSnapshot;
  }): CompactionCheckpointRecord;
  getLatestCompactionCheckpoint(input: {
    readonly threadId: string;
  }): CompactionCheckpointRecord | null;
  countCompactionCheckpoints(): number;
  cacheGet(input: {
    readonly cacheKey: string;
    readonly now?: number;
    readonly hitTokensSaved?: number;
  }): CacheGetResult | null;
  cacheSet(input: {
    readonly cacheKey: string;
    readonly namespace: string;
    readonly valueJson: string;
    readonly tokensSaved?: number;
    readonly expiresAt?: number | null;
    readonly now?: number;
    readonly maxEntries?: number;
  }): void;
  cacheRecordSavings(input: {
    readonly cacheKey: string;
    readonly namespace: string;
    readonly valueJson: string;
    readonly tokensSaved: number;
    readonly expiresAt?: number | null;
    readonly now?: number;
    readonly maxEntries?: number;
  }): void;
  cacheClear(input?: { readonly namespace?: string }): number;
  getCacheStats(): ContextStats;
  recallThreadHistory(input: {
    readonly threadId: string;
    readonly query?: string;
    readonly eventId?: number;
    readonly maxTokens?: number;
  }): RecallThreadHistoryResult;
}

/** @primitive ContextStore
 * @invariants Checkpoint projections are separate from the append-only journal and pin records.
 * @consumers SqliteWorkerClient, BackgroundCompactor, HandoffCompiler
 */
export function createContextStore(db: Database, nowFn: () => number = Date.now): ContextStore {
  const hasPinKindColumn = (): boolean => {
    try {
      const cols = db.query<{ name: string }, []>('PRAGMA table_info(context_pins)').all();
      return cols.some((c) => c.name === 'pin_kind');
    } catch {
      return false;
    }
  };
  const hasUpToEventIdColumn = (): boolean => {
    try {
      const cols = db
        .query<{ name: string }, []>('PRAGMA table_info(compaction_checkpoints)')
        .all();
      return cols.some((c) => c.name === 'up_to_event_id');
    } catch {
      return false;
    }
  };
  const saveSemanticSnapshot = (input: SemanticSnapshot): void => {
    const snapshot = SemanticSnapshotSchema.parse(input);
    db.run(
      `INSERT INTO context_snapshots (thread_id, turn_id, snapshot_json) VALUES (?, ?, ?)
       ON CONFLICT(thread_id, turn_id) DO UPDATE SET snapshot_json = excluded.snapshot_json`,
      [snapshot.threadId, snapshot.turnId, JSON.stringify(snapshot)],
    );
  };
  const evictOverflow = (maxEntries: number): void => {
    const cap = Math.max(1, Math.floor(maxEntries));
    const countRow = db.query<{ cnt: number }, []>('SELECT COUNT(*) AS cnt FROM local_cache').get();
    const excess = (countRow?.cnt ?? 0) - cap;
    if (excess <= 0) return;
    db.query(
      `DELETE FROM local_cache
       WHERE cache_key IN (
         SELECT cache_key FROM local_cache
         ORDER BY last_accessed_at ASC, cache_key ASC
         LIMIT ?1
       )`,
    ).run(excess);
  };

  return {
    listContextPins({ threadId }) {
      if (hasPinKindColumn()) {
        return db
          .query<
            {
              id: string;
              threadId: string;
              kind: ContextPin['kind'];
              pinKind: ContextPin['pinKind'] | null;
              target: string;
              tokenCount: number;
              createdAt: number;
            },
            [string]
          >(
            `SELECT id, thread_id AS threadId, kind, pin_kind AS pinKind, target, token_count AS tokenCount,
             created_at AS createdAt FROM context_pins WHERE thread_id = ? ORDER BY created_at, id`,
          )
          .all(threadId)
          .map(({ pinKind, ...row }) =>
            ContextPinSchema.parse(pinKind ? { ...row, pinKind } : row),
          );
      }
      return db
        .query<ContextPin, [string]>(
          `SELECT id, thread_id AS threadId, kind, target, token_count AS tokenCount,
          created_at AS createdAt FROM context_pins WHERE thread_id = ? ORDER BY created_at, id`,
        )
        .all(threadId)
        .map((row) => ContextPinSchema.parse(row));
    },
    saveContextPin(input) {
      const pin = ContextPinSchema.parse(input);
      if (hasPinKindColumn()) {
        db.run(
          `INSERT INTO context_pins (thread_id, id, kind, pin_kind, target, token_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(thread_id, id) DO UPDATE SET kind = excluded.kind, pin_kind = excluded.pin_kind,
             target = excluded.target, token_count = excluded.token_count, created_at = excluded.created_at`,
          [
            pin.threadId,
            pin.id,
            pin.kind,
            pin.pinKind ?? null,
            pin.target,
            pin.tokenCount,
            pin.createdAt,
          ],
        );
        return;
      }
      db.run(
        `INSERT INTO context_pins (thread_id, id, kind, target, token_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id, id) DO UPDATE SET kind = excluded.kind, target = excluded.target,
           token_count = excluded.token_count, created_at = excluded.created_at`,
        [pin.threadId, pin.id, pin.kind, pin.target, pin.tokenCount, pin.createdAt],
      );
    },
    saveSemanticSnapshot,
    getSemanticSnapshot({ threadId, turnId }) {
      const row = db
        .query<{ snapshot_json: string }, [string, string]>(
          'SELECT snapshot_json FROM context_snapshots WHERE thread_id = ? AND turn_id = ?',
        )
        .get(threadId, turnId);
      return row ? SemanticSnapshotSchema.parse(JSON.parse(row.snapshot_json)) : null;
    },
    getContextSettings() {
      const row = db
        .query<{ settings_json: string }, []>(
          'SELECT settings_json FROM context_settings WHERE id = 1',
        )
        .get();
      if (!row) return { ...DEFAULT_CONTEXT_SETTINGS };
      try {
        const parsed = contextSettingsSchema.safeParse(JSON.parse(row.settings_json));
        return parsed.success ? parsed.data : { ...DEFAULT_CONTEXT_SETTINGS };
      } catch {
        return { ...DEFAULT_CONTEXT_SETTINGS };
      }
    },

    updateContextSettings(settings) {
      const parsed = contextSettingsSchema.parse(settings);
      const ts = nowFn();
      db.query(
        `INSERT INTO context_settings (id, settings_json, updated_at)
         VALUES (1, ?1, ?2)
         ON CONFLICT(id) DO UPDATE SET
           settings_json = excluded.settings_json,
           updated_at = excluded.updated_at`,
      ).run(JSON.stringify(parsed), ts);
      return parsed;
    },

    upsertTurnTokenUsage(input) {
      const ts = nowFn();
      const inputTokens = Math.max(0, Math.floor(input.inputTokens));
      const outputTokens = Math.max(0, Math.floor(input.outputTokens));
      const cacheReadTokens = Math.max(0, Math.floor(input.cacheReadTokens ?? 0));
      const cacheWriteTokens = Math.max(0, Math.floor(input.cacheWriteTokens ?? 0));
      const isEstimated = input.isEstimated ? 1 : 0;
      const providerFamily = input.providerFamily ?? null;

      db.query(
        `INSERT INTO turn_token_usage (
           turn_id, thread_id, input_tokens, output_tokens, cache_read_tokens,
           cache_write_tokens, is_estimated, provider_family, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(turn_id) DO UPDATE SET
           input_tokens = excluded.input_tokens,
           output_tokens = excluded.output_tokens,
           cache_read_tokens = excluded.cache_read_tokens,
           cache_write_tokens = excluded.cache_write_tokens,
           is_estimated = excluded.is_estimated,
           provider_family = COALESCE(excluded.provider_family, turn_token_usage.provider_family),
           updated_at = excluded.updated_at`,
      ).run(
        input.turnId,
        input.threadId,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        isEstimated,
        providerFamily,
        ts,
      );

      return {
        turnId: input.turnId,
        threadId: input.threadId,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        isEstimated: isEstimated === 1,
        providerFamily,
        updatedAt: ts,
      };
    },

    reconcileTurnTokenUsage(input) {
      return this.upsertTurnTokenUsage({
        ...input,
        isEstimated: false,
      });
    },

    getThreadTokenUsage(input) {
      const rows = db
        .query<
          {
            turn_id: string;
            thread_id: string;
            input_tokens: number;
            output_tokens: number;
            cache_read_tokens: number;
            cache_write_tokens: number;
            is_estimated: number;
            provider_family: string | null;
            updated_at: number;
          },
          [string]
        >(
          `SELECT turn_id, thread_id, input_tokens, output_tokens, cache_read_tokens,
                  cache_write_tokens, is_estimated, provider_family, updated_at
           FROM turn_token_usage
           WHERE thread_id = ?1
           ORDER BY updated_at ASC, turn_id ASC`,
        )
        .all(input.threadId);
      return rows.map((r) => ({
        turnId: r.turn_id,
        threadId: r.thread_id,
        inputTokens: r.input_tokens,
        outputTokens: r.output_tokens,
        cacheReadTokens: r.cache_read_tokens,
        cacheWriteTokens: r.cache_write_tokens,
        isEstimated: r.is_estimated === 1,
        providerFamily: r.provider_family,
        updatedAt: r.updated_at,
      }));
    },

    saveCompactionCheckpoint(input) {
      const ts = nowFn();
      const tokenCount = Math.max(0, Math.floor(input.tokenCount));
      const sourceTokens = Math.max(0, Math.floor(input.sourceTokens));
      const modelUsed = input.modelUsed ?? null;
      const upToEventId = input.upToEventId ?? null;
      db.transaction(() => {
        if (input.snapshot) {
          if (
            input.snapshot.threadId !== input.threadId ||
            input.snapshot.turnId !== input.upToTurnId
          ) {
            throw new Error('Snapshot does not match its compaction checkpoint');
          }
          saveSemanticSnapshot(input.snapshot);
        }
        if (hasUpToEventIdColumn()) {
          db.query(
            `INSERT INTO compaction_checkpoints (
             id, thread_id, up_to_turn_id, up_to_event_id, summary_md, token_count, source_tokens, model_used, created_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
           ON CONFLICT(id) DO UPDATE SET
             up_to_turn_id = excluded.up_to_turn_id,
             up_to_event_id = excluded.up_to_event_id,
             summary_md = excluded.summary_md,
             token_count = excluded.token_count,
             source_tokens = excluded.source_tokens,
             model_used = excluded.model_used,
             created_at = excluded.created_at`,
          ).run(
            input.id,
            input.threadId,
            input.upToTurnId,
            upToEventId,
            input.summaryMd,
            tokenCount,
            sourceTokens,
            modelUsed,
            ts,
          );
        } else {
          db.query(
            `INSERT INTO compaction_checkpoints (
             id, thread_id, up_to_turn_id, summary_md, token_count, source_tokens, model_used, created_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
           ON CONFLICT(id) DO UPDATE SET
             up_to_turn_id = excluded.up_to_turn_id,
             summary_md = excluded.summary_md,
             token_count = excluded.token_count,
             source_tokens = excluded.source_tokens,
             model_used = excluded.model_used,
             created_at = excluded.created_at`,
          ).run(
            input.id,
            input.threadId,
            input.upToTurnId,
            input.summaryMd,
            tokenCount,
            sourceTokens,
            modelUsed,
            ts,
          );
        }
      }).immediate();
      return {
        id: input.id,
        threadId: input.threadId,
        upToTurnId: input.upToTurnId,
        ...(upToEventId !== null ? { upToEventId } : {}),
        summaryMd: input.summaryMd,
        tokenCount,
        sourceTokens,
        modelUsed,
        createdAt: ts,
      };
    },

    getLatestCompactionCheckpoint(input) {
      const withEventId = hasUpToEventIdColumn();
      const row = db
        .query<
          {
            id: string;
            thread_id: string;
            up_to_turn_id: string;
            up_to_event_id?: number | null;
            summary_md: string;
            token_count: number;
            source_tokens: number;
            model_used: string | null;
            created_at: number;
          },
          [string]
        >(
          withEventId
            ? `SELECT id, thread_id, up_to_turn_id, up_to_event_id, summary_md, token_count, source_tokens, model_used, created_at
               FROM compaction_checkpoints
               WHERE thread_id = ?1
               ORDER BY created_at DESC, id DESC
               LIMIT 1`
            : `SELECT id, thread_id, up_to_turn_id, summary_md, token_count, source_tokens, model_used, created_at
               FROM compaction_checkpoints
               WHERE thread_id = ?1
               ORDER BY created_at DESC, id DESC
               LIMIT 1`,
        )
        .get(input.threadId);
      if (!row) return null;
      return {
        id: row.id,
        threadId: row.thread_id,
        upToTurnId: row.up_to_turn_id,
        ...(row.up_to_event_id !== undefined && row.up_to_event_id !== null
          ? { upToEventId: row.up_to_event_id }
          : {}),
        summaryMd: row.summary_md,
        tokenCount: row.token_count,
        sourceTokens: row.source_tokens,
        modelUsed: row.model_used,
        createdAt: row.created_at,
      };
    },

    countCompactionCheckpoints() {
      const row = db
        .query<{ cnt: number }, []>('SELECT COUNT(*) AS cnt FROM compaction_checkpoints')
        .get();
      return row?.cnt ?? 0;
    },

    cacheGet(input) {
      const ts = input.now ?? nowFn();
      const row = db
        .query<{ value_json: string; tokens_saved: number; expires_at: number | null }, [string]>(
          'SELECT value_json, tokens_saved, expires_at FROM local_cache WHERE cache_key = ?1',
        )
        .get(input.cacheKey);
      if (!row) return null;
      if (row.expires_at !== null && row.expires_at <= ts) {
        db.query('DELETE FROM local_cache WHERE cache_key = ?1').run(input.cacheKey);
        return null;
      }
      const increment = Math.max(0, Math.floor(input.hitTokensSaved ?? 0));
      db.query(
        'UPDATE local_cache SET last_accessed_at = ?1, tokens_saved = tokens_saved + ?2 WHERE cache_key = ?3',
      ).run(ts, increment, input.cacheKey);
      return {
        valueJson: row.value_json,
        tokensSaved: row.tokens_saved + increment,
      };
    },

    cacheSet(input) {
      const ts = input.now ?? nowFn();
      const tokensSaved = Math.max(0, Math.floor(input.tokensSaved ?? 0));
      const expiresAt = input.expiresAt ?? null;
      db.query(
        `INSERT INTO local_cache (
           cache_key, namespace, value_json, tokens_saved, expires_at, last_accessed_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(cache_key) DO UPDATE SET
           namespace = excluded.namespace,
           value_json = excluded.value_json,
           tokens_saved = excluded.tokens_saved,
           expires_at = excluded.expires_at,
           last_accessed_at = excluded.last_accessed_at`,
      ).run(input.cacheKey, input.namespace, input.valueJson, tokensSaved, expiresAt, ts);
      evictOverflow(input.maxEntries ?? 5_000);
    },

    cacheRecordSavings(input) {
      const ts = input.now ?? nowFn();
      const tokensSaved = Math.max(0, Math.floor(input.tokensSaved));
      const expiresAt = input.expiresAt ?? null;
      db.query(
        `INSERT INTO local_cache (
           cache_key, namespace, value_json, tokens_saved, expires_at, last_accessed_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(cache_key) DO UPDATE SET
           namespace = excluded.namespace,
           value_json = excluded.value_json,
           tokens_saved = local_cache.tokens_saved + excluded.tokens_saved,
           expires_at = excluded.expires_at,
           last_accessed_at = excluded.last_accessed_at`,
      ).run(input.cacheKey, input.namespace, input.valueJson, tokensSaved, expiresAt, ts);
      evictOverflow(input.maxEntries ?? 5_000);
    },

    cacheClear(input) {
      const ns = input?.namespace;
      if (ns) {
        const res = db.query('DELETE FROM local_cache WHERE namespace = ?1').run(ns);
        return res.changes;
      }
      const res = db.query('DELETE FROM local_cache').run();
      return res.changes;
    },

    getCacheStats() {
      const totals = db
        .query<{ entries: number; tokens_saved: number }, []>(
          'SELECT COUNT(*) AS entries, COALESCE(SUM(tokens_saved), 0) AS tokens_saved FROM local_cache',
        )
        .get();
      const nsRows = db
        .query<{ namespace: string; entries: number; tokens_saved: number }, []>(
          `SELECT namespace, COUNT(*) AS entries, COALESCE(SUM(tokens_saved), 0) AS tokens_saved
           FROM local_cache
           GROUP BY namespace
           ORDER BY tokens_saved DESC, namespace ASC`,
        )
        .all();
      const byNamespace: ContextCacheNamespaceStats[] = nsRows.map((row) => ({
        namespace: row.namespace,
        entries: row.entries,
        tokensSaved: row.tokens_saved,
      }));
      return {
        totalEntries: totals?.entries ?? 0,
        totalTokensSaved: totals?.tokens_saved ?? 0,
        compactionCheckpoints: this.countCompactionCheckpoints(),
        byNamespace,
      };
    },

    recallThreadHistory(input) {
      return recallThreadHistory({
        db,
        threadId: input.threadId,
        query: input.query,
        eventId: input.eventId,
        maxTokens: input.maxTokens,
      });
    },
  };
}
