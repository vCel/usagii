import { type BaselineKey, baselineKeySchema, type RunTimings } from '@usagii/shared';

export type BaselineErrorCode = 'unpinned_baseline' | 'unmeasured_threshold';

export class BaselineError extends Error {
  readonly code: BaselineErrorCode;

  constructor(code: BaselineErrorCode, message: string) {
    super(message);
    this.name = 'BaselineError';
    this.code = code;
  }
}

const UNPINNED_WORDS = new Set(['latest', 'any', 'unpinned', 'unknown', 'dev', '*']);

/** Rejects any unpinned or wildcard baseline key before reproducible baseline claims. */
export function assertPinnedBaselineKey(key: BaselineKey): BaselineKey {
  const parsed = baselineKeySchema.safeParse(key);
  if (!parsed.success) {
    throw new BaselineError('unpinned_baseline', 'baseline key is incomplete or unpinned');
  }
  if (UNPINNED_WORDS.has(parsed.data.browserBuild.trim().toLowerCase())) {
    throw new BaselineError('unpinned_baseline', 'browser build must be pinned');
  }
  return parsed.data;
}

/** Deterministic SHA-256 digest of canonical pinned baseline metadata. */
export function hashBaselineKey(key: BaselineKey): string {
  const pinned = assertPinnedBaselineKey(key);
  const canonical = JSON.stringify({
    browserBuild: pinned.browserBuild,
    browserKind: pinned.browserKind,
    commitSha: pinned.commitSha,
    deviceScaleFactor: pinned.deviceScaleFactor,
    fontSetDigest: pinned.fontSetDigest,
    viewportHeight: pinned.viewportHeight,
    viewportWidth: pinned.viewportWidth,
  });
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(canonical);
  return hasher.digest('hex');
}

export interface StoredBaseline {
  readonly digest: string;
  readonly key: BaselineKey;
  readonly timings: RunTimings;
}

/** Stores pinned baselines and enforces measurement before pass/fail threshold assertions. */
export class BaselineStore {
  private readonly records = new Map<string, StoredBaseline>();

  recordBaseline(key: BaselineKey, timings: RunTimings): { digest: string; timings: RunTimings } {
    const pinned = assertPinnedBaselineKey(key);
    const digest = hashBaselineKey(pinned);
    this.records.set(digest, { digest, key: pinned, timings: { ...timings } });
    return { digest, timings: { ...timings } };
  }

  getBaseline(digest: string): { key: BaselineKey; timings: RunTimings } | undefined {
    const entry = this.records.get(digest);
    return entry ? { key: entry.key, timings: entry.timings } : undefined;
  }

  assertMeasuredPassThreshold(
    measuredMs: number | undefined,
    maxAllowedMs: number,
  ): { passed: boolean; measuredMs: number; maxAllowedMs: number } {
    if (
      measuredMs === undefined ||
      !Number.isFinite(measuredMs) ||
      measuredMs < 0 ||
      !Number.isFinite(maxAllowedMs) ||
      maxAllowedMs <= 0
    ) {
      throw new BaselineError(
        'unmeasured_threshold',
        'cannot assert a pass threshold without a real timing measurement',
      );
    }
    return {
      passed: measuredMs <= maxAllowedMs,
      measuredMs,
      maxAllowedMs,
    };
  }

  async measureStage<T>(fn: () => Promise<T>): Promise<{ value: T; durationMs: number }> {
    return measureStage(fn);
  }
}

export async function measureStage<T>(
  fn: () => Promise<T>,
): Promise<{ value: T; durationMs: number }> {
  const start = performance.now();
  const value = await fn();
  return { value, durationMs: Math.max(0, performance.now() - start) };
}
