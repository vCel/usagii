/**
 * @primitive HarnessPool
 * @invariants
 * - Bounds warm harness sessions per thread to `maxWarm` (`1..2`, default `2`) with deterministic LRU eviction and idle TTL reaping.
 * - Tracks `preSwitchSha` (the switch base: a `git stash create` snapshot of the working tree, or `HEAD`) per `(threadId, harnessKey)` so an `A -> B -> A` round-trip can inject a diff-only delta (`git diff <base> --` + `<=300`-token summary) without resetting `A`'s server-side prompt cache.
 * - `getWarmSession` refreshes LRU order and idle time; `peekWarmSession` is read-only (for previews).
 * - Eviction invokes any registered `onEvict` cleanup hook without throwing back into the hot switch path.
 * @consumers `HandoffCompiler`, `DurableChatService`, `packages/engine/test/handoff-compiler.test.ts`
 */

export const HARNESS_POOL_DEFAULT_MAX_WARM = 2;
export const HARNESS_POOL_DEFAULT_IDLE_TTL_MS = 10 * 60 * 1_000;

export interface WarmHarnessSession {
  readonly threadId: string;
  readonly harnessKey: string;
  readonly sessionId: string;
  readonly prefixHash: string | null;
  readonly preSwitchSha: string | null;
  readonly lastActiveAt: number;
  readonly switchedAwayAt: number | null;
}

export interface HarnessPoolOptions {
  readonly maxWarm?: number;
  readonly idleTtlMs?: number;
  readonly now?: () => number;
  readonly onEvict?: (session: WarmHarnessSession) => void;
}

/** Pool key for a harness identity: `route:harness` plus `:provider` when one is set. */
export function buildHarnessKey(identity: {
  readonly route: string;
  readonly harnessId: string | null;
  readonly providerId?: string | null;
}): string {
  const harness = identity.harnessId ?? identity.route;
  const provider = identity.providerId ?? '';
  return provider ? `${identity.route}:${harness}:${provider}` : `${identity.route}:${harness}`;
}

export class HarnessPool {
  readonly maxWarm: number;
  readonly idleTtlMs: number;
  private readonly now: () => number;
  private readonly onEvict?: (session: WarmHarnessSession) => void;
  /** threadId -> Map<harnessKey, WarmHarnessSession> ordered oldest-to-newest (LRU). */
  private readonly byThread = new Map<string, Map<string, WarmHarnessSession>>();

  constructor(options: HarnessPoolOptions = {}) {
    this.maxWarm = Math.max(1, Math.min(2, options.maxWarm ?? HARNESS_POOL_DEFAULT_MAX_WARM));
    this.idleTtlMs = Math.max(1_000, options.idleTtlMs ?? HARNESS_POOL_DEFAULT_IDLE_TTL_MS);
    this.now = options.now ?? Date.now;
    this.onEvict = options.onEvict;
  }

  private getThreadMap(threadId: string): Map<string, WarmHarnessSession> {
    let map = this.byThread.get(threadId);
    if (!map) {
      map = new Map();
      this.byThread.set(threadId, map);
    }
    return map;
  }

  private notifyEvict(session: WarmHarnessSession): void {
    try {
      this.onEvict?.(session);
    } catch {
      // Best-effort eviction callback; never break switch compilation.
    }
  }

  /** Reaps warm sessions whose idle duration exceeded `idleTtlMs`. */
  pruneExpired(threadId?: string): number {
    const cutoff = this.now() - this.idleTtlMs;
    let evicted = 0;
    const targets =
      threadId !== undefined
        ? [[threadId, this.byThread.get(threadId)] as const].filter(
            (entry): entry is readonly [string, Map<string, WarmHarnessSession>] =>
              Boolean(entry[1]),
          )
        : [...this.byThread.entries()];

    for (const [tid, map] of targets) {
      for (const [key, session] of map) {
        if (session.lastActiveAt <= cutoff) {
          map.delete(key);
          this.notifyEvict(session);
          evicted += 1;
        }
      }
      if (map.size === 0) this.byThread.delete(tid);
    }
    return evicted;
  }

  /** Marks a harness session warm and refreshes its LRU position, evicting the oldest beyond `maxWarm`. */
  markWarm(input: {
    readonly threadId: string;
    readonly harnessKey: string;
    readonly sessionId: string;
    readonly prefixHash?: string | null;
    readonly preSwitchSha?: string | null;
  }): WarmHarnessSession {
    this.pruneExpired(input.threadId);
    const map = this.getThreadMap(input.threadId);
    const existing = map.get(input.harnessKey);
    const ts = this.now();
    const record: WarmHarnessSession = {
      threadId: input.threadId,
      harnessKey: input.harnessKey,
      sessionId: input.sessionId,
      prefixHash: input.prefixHash ?? existing?.prefixHash ?? null,
      preSwitchSha:
        input.preSwitchSha !== undefined ? input.preSwitchSha : (existing?.preSwitchSha ?? null),
      lastActiveAt: ts,
      switchedAwayAt: existing?.switchedAwayAt ?? null,
    };
    map.delete(input.harnessKey);
    map.set(input.harnessKey, record);

    while (map.size > this.maxWarm) {
      const oldest = map.entries().next();
      if (oldest.done) break;
      const [evictedKey, evictedSession] = oldest.value;
      map.delete(evictedKey);
      this.notifyEvict(evictedSession);
    }
    return record;
  }

  /** Records the switch base (`preSwitchSha`) when switching away from `harnessKey` so round-trips can diff from it. */
  recordSwitchAway(input: {
    readonly threadId: string;
    readonly harnessKey: string;
    readonly sessionId?: string;
    readonly prefixHash?: string | null;
    readonly preSwitchSha: string | null;
  }): WarmHarnessSession {
    this.pruneExpired(input.threadId);
    const map = this.getThreadMap(input.threadId);
    const existing = map.get(input.harnessKey);
    const ts = this.now();
    const record: WarmHarnessSession = {
      threadId: input.threadId,
      harnessKey: input.harnessKey,
      sessionId: input.sessionId ?? existing?.sessionId ?? `warm-${input.harnessKey}`,
      prefixHash: input.prefixHash ?? existing?.prefixHash ?? null,
      preSwitchSha: input.preSwitchSha,
      lastActiveAt: ts,
      switchedAwayAt: ts,
    };
    map.delete(input.harnessKey);
    map.set(input.harnessKey, record);

    while (map.size > this.maxWarm) {
      const oldest = map.entries().next();
      if (oldest.done) break;
      const [evictedKey, evictedSession] = oldest.value;
      map.delete(evictedKey);
      this.notifyEvict(evictedSession);
    }
    return record;
  }

  /** Returns a live warm session for `(threadId, harnessKey)` if present and not expired. */
  getWarmSession(threadId: string, harnessKey: string): WarmHarnessSession | null {
    this.pruneExpired(threadId);
    const map = this.byThread.get(threadId);
    const session = map?.get(harnessKey);
    if (!session) return null;
    // Touch LRU order on reuse.
    const refreshed: WarmHarnessSession = {
      ...session,
      lastActiveAt: this.now(),
    };
    map?.delete(harnessKey);
    map?.set(harnessKey, refreshed);
    return refreshed;
  }

  /**
   * Read-only variant of {@link getWarmSession} for previews: no LRU refresh, no `lastActiveAt`
   * bump and no pruning, so a UI preflight can never keep a stale session warm.
   */
  peekWarmSession(threadId: string, harnessKey: string): WarmHarnessSession | null {
    const session = this.byThread.get(threadId)?.get(harnessKey);
    if (!session) return null;
    return session.lastActiveAt <= this.now() - this.idleTtlMs ? null : session;
  }

  /** Evicts a single warm harness session. */
  evict(threadId: string, harnessKey: string): boolean {
    const map = this.byThread.get(threadId);
    const existing = map?.get(harnessKey);
    if (!map || !existing) return false;
    map.delete(harnessKey);
    if (map.size === 0) this.byThread.delete(threadId);
    this.notifyEvict(existing);
    return true;
  }

  /** Lists active warm sessions for `threadId` in LRU order (oldest first). */
  listWarm(threadId: string): readonly WarmHarnessSession[] {
    this.pruneExpired(threadId);
    return [...(this.byThread.get(threadId)?.values() ?? [])];
  }
}
