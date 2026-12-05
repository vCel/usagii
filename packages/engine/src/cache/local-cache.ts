import type { ContextStats } from '@usagii/shared';
import type { ContextStore } from '../db/context-store';
import type { SqliteWorkerClient } from '../db/worker-client';

export const DEFAULT_CACHE_MAX_ENTRIES = 5_000;

export interface LocalCacheBackend {
  cacheGet(input: {
    readonly cacheKey: string;
    readonly now?: number;
    readonly hitTokensSaved?: number;
  }):
    | Promise<{ readonly valueJson: string; readonly tokensSaved: number } | null>
    | {
        readonly valueJson: string;
        readonly tokensSaved: number;
      }
    | null;
  cacheSet(input: {
    readonly cacheKey: string;
    readonly namespace: string;
    readonly valueJson: string;
    readonly tokensSaved?: number;
    readonly expiresAt?: number | null;
    readonly now?: number;
    readonly maxEntries?: number;
  }): Promise<void> | void;
  cacheRecordSavings(input: {
    readonly cacheKey: string;
    readonly namespace: string;
    readonly valueJson: string;
    readonly tokensSaved: number;
    readonly expiresAt?: number | null;
    readonly now?: number;
    readonly maxEntries?: number;
  }): Promise<void> | void;
  cacheClear(namespace?: string): Promise<number> | number;
  getCacheStats(): Promise<ContextStats> | ContextStats;
}

export function createWorkerCacheBackend(worker: SqliteWorkerClient): LocalCacheBackend {
  return {
    cacheGet: (input) => worker.contextOp('cacheGet', input),
    cacheSet: (input) => worker.contextOp('cacheSet', input),
    cacheRecordSavings: (input) => worker.contextOp('cacheRecordSavings', input),
    cacheClear: (namespace) => worker.contextOp('cacheClear', { namespace }),
    getCacheStats: () => worker.contextOp('getCacheStats'),
  };
}

export function createDirectStoreCacheBackend(store: ContextStore): LocalCacheBackend {
  return {
    cacheGet: (input) => store.cacheGet(input),
    cacheSet: (input) => store.cacheSet(input),
    cacheRecordSavings: (input) => store.cacheRecordSavings(input),
    cacheClear: (namespace) => store.cacheClear({ namespace }),
    getCacheStats: () => store.getCacheStats(),
  };
}

export interface LocalCacheOptions {
  readonly backend: LocalCacheBackend;
  readonly now?: () => number;
  readonly maxEntries?: number;
}

export class LocalCache {
  private readonly backend: LocalCacheBackend;
  private readonly now: () => number;
  private readonly maxEntries: number;

  constructor(options: LocalCacheOptions) {
    this.backend = options.backend;
    this.now = options.now ?? Date.now;
    this.maxEntries = options.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES;
  }

  async get<T>(key: string, hitTokensSaved = 0): Promise<T | undefined> {
    const row = await this.backend.cacheGet({
      cacheKey: key,
      now: this.now(),
      hitTokensSaved,
    });
    if (!row) return undefined;
    try {
      return JSON.parse(row.valueJson) as T;
    } catch {
      return undefined;
    }
  }

  async set<T>(
    key: string,
    namespace: string,
    value: T,
    options?: {
      readonly ttlMs?: number;
      readonly tokensSaved?: number;
    },
  ): Promise<void> {
    const now = this.now();
    const expiresAt =
      options?.ttlMs !== undefined && Number.isFinite(options.ttlMs)
        ? now + Math.max(1, Math.floor(options.ttlMs))
        : null;
    await this.backend.cacheSet({
      cacheKey: key,
      namespace,
      valueJson: JSON.stringify(value),
      tokensSaved: Math.max(0, Math.floor(options?.tokensSaved ?? 0)),
      expiresAt,
      now,
      maxEntries: this.maxEntries,
    });
  }

  async getOrCompute<T>(input: {
    readonly key: string;
    readonly namespace: string;
    readonly ttlMs?: number;
    readonly estimateTokensSaved?: (value: T) => number;
    readonly compute: () => Promise<T> | T;
  }): Promise<{ readonly value: T; readonly hit: boolean }> {
    const cached = await this.get<T>(input.key);
    if (cached !== undefined) {
      const hitSavings = input.estimateTokensSaved
        ? Math.max(0, Math.floor(input.estimateTokensSaved(cached)))
        : 0;
      if (hitSavings > 0) {
        await this.backend.cacheGet({
          cacheKey: input.key,
          now: this.now(),
          hitTokensSaved: hitSavings,
        });
      }
      return { value: cached, hit: true };
    }
    const computed = await input.compute();
    const initialSavings = input.estimateTokensSaved
      ? Math.max(0, Math.floor(input.estimateTokensSaved(computed)))
      : 0;
    await this.set(input.key, input.namespace, computed, {
      ttlMs: input.ttlMs,
      tokensSaved: initialSavings,
    });
    return { value: computed, hit: false };
  }

  async recordSavings(input: {
    readonly key: string;
    readonly namespace: string;
    readonly tokensSaved: number;
    readonly metadata?: unknown;
    readonly ttlMs?: number;
  }): Promise<void> {
    const now = this.now();
    const expiresAt =
      input.ttlMs !== undefined && Number.isFinite(input.ttlMs)
        ? now + Math.max(1, Math.floor(input.ttlMs))
        : null;
    await this.backend.cacheRecordSavings({
      cacheKey: input.key,
      namespace: input.namespace,
      valueJson: JSON.stringify(input.metadata ?? {}),
      tokensSaved: Math.max(0, Math.floor(input.tokensSaved)),
      expiresAt,
      now,
      maxEntries: this.maxEntries,
    });
  }

  async clear(namespace?: string): Promise<number> {
    return await this.backend.cacheClear(namespace);
  }

  async getStats(): Promise<ContextStats> {
    return await this.backend.getCacheStats();
  }
}
