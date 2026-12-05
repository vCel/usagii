import type { GitAheadBehind, GitService } from './service';

/**
 * @primitive GitBackgroundRefresher
 * @invariants
 * - Schedules non-blocking background fetches via `GitService.backgroundFetch()` which never writes
 *   `.git/FETCH_HEAD` (`--no-write-fetch-head`).
 * - Computes ahead/behind counts strictly from local refs (`GitService.getAheadBehind()`), never
 *   blocking status reads on network I/O.
 * - Coalesces concurrent refreshes per repository (single-flight), enforces a configurable
 *   cooldown interval, bounds per-repo state (`maxEntries`, default 256, oldest-entry eviction),
 *   and never produces unhandled rejections.
 * @consumers `WorkspaceService` (owns it; the `git.status` handler schedules fetches and reads
 *   `latest(repoPath)`)
 */

export interface GitRefreshSnapshot {
  readonly repoPath: string;
  readonly fetched: boolean;
  readonly aheadBehind: GitAheadBehind;
  readonly updatedAt: number;
}

export interface GitBackgroundRefresherOptions {
  readonly git: Pick<GitService, 'backgroundFetch' | 'getAheadBehind'>;
  readonly cooldownMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
  readonly onUpdate?: (snapshot: GitRefreshSnapshot) => void;
}

const DEFAULT_MAX_ENTRIES = 256;

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export class GitBackgroundRefresher {
  private readonly git: Pick<GitService, 'backgroundFetch' | 'getAheadBehind'>;
  private readonly cooldownMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly onUpdate?: (snapshot: GitRefreshSnapshot) => void;
  private readonly inFlight = new Map<string, Promise<GitRefreshSnapshot>>();
  private readonly lastRunAt = new Map<string, number>();
  private readonly latestByRepo = new Map<string, GitRefreshSnapshot>();
  private disposed = false;

  constructor(options: GitBackgroundRefresherOptions) {
    this.git = options.git;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.now = options.now ?? (() => Date.now());
    this.onUpdate = options.onUpdate;
  }

  scheduleRefresh(
    repoPath: string,
    options: { readonly distro?: string; readonly force?: boolean } = {},
  ): Promise<GitRefreshSnapshot> | null {
    if (this.disposed) return null;
    const existing = this.inFlight.get(repoPath);
    if (existing) return existing;

    const last = this.lastRunAt.get(repoPath);
    if (!options.force && last !== undefined && this.now() - last < this.cooldownMs) {
      return null;
    }

    const run = async (): Promise<GitRefreshSnapshot> => {
      const fetched = await this.git.backgroundFetch(repoPath, { distro: options.distro });
      const aheadBehind = await this.git.getAheadBehind(repoPath, options.distro);
      const snapshot: GitRefreshSnapshot = {
        repoPath,
        fetched,
        aheadBehind,
        updatedAt: this.now(),
      };
      if (!this.disposed) {
        setBounded(this.latestByRepo, repoPath, snapshot, this.maxEntries);
        this.onUpdate?.(snapshot);
      }
      return snapshot;
    };
    // `.finally` always runs after `inFlight.set` below, so a fast failure can never leave a
    // settled promise cached in `inFlight` (which would wedge this repo forever).
    const job: Promise<GitRefreshSnapshot> = run().finally(() => {
      // Cooldown applies to failures too, so a broken remote is not hammered on every status read.
      if (!this.disposed) {
        setBounded(this.lastRunAt, repoPath, this.now(), this.maxEntries);
      }
      if (this.inFlight.get(repoPath) === job) this.inFlight.delete(repoPath);
    });
    // Fire-and-forget callers must never surface an unhandled rejection; awaiting callers still see it.
    job.catch(() => undefined);

    this.inFlight.set(repoPath, job);
    return job;
  }

  /** Last successful snapshot for `repoPath`, or `undefined` before the first refresh completes. */
  latest(repoPath: string): GitRefreshSnapshot | undefined {
    return this.latestByRepo.get(repoPath);
  }

  /** Stops emitting updates; in-flight fetches finish but their results are dropped. */
  dispose(): void {
    this.disposed = true;
    this.latestByRepo.clear();
    this.lastRunAt.clear();
  }
}
