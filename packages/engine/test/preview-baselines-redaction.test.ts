import { describe, expect, test } from 'bun:test';
import type { BaselineKey, RunTimings, TraceRetentionPolicy } from '@usagii/shared';

interface BaselinesModule {
  assertPinnedBaselineKey(key: BaselineKey): BaselineKey;
  hashBaselineKey(key: BaselineKey): string;
  BaselineStore: new () => {
    recordBaseline(key: BaselineKey, timings: RunTimings): { digest: string; timings: RunTimings };
    getBaseline(digest: string): { key: BaselineKey; timings: RunTimings } | undefined;
    assertMeasuredPassThreshold(
      measuredMs: number | undefined,
      maxAllowedMs: number,
    ): { passed: boolean; measuredMs: number; maxAllowedMs: number };
  };
  measureStage<T>(fn: () => Promise<T>): Promise<{ value: T; durationMs: number }>;
}

interface StoredTraceEntry {
  readonly traceId: string;
  readonly capturedAtMs: number;
  readonly byteLength: number;
  readonly redacted: boolean;
  readonly serializedJson: string;
}

interface RedactionModule {
  redactSensitiveText(text: string, extraCanaries?: readonly string[]): string;
  redactRecord<T>(value: T, extraCanaries?: readonly string[]): T;
  TraceRecorder: new (opts: {
    traceId: string;
    extraCanaries?: readonly string[];
    now?: () => number;
  }) => {
    enterCredentialEntry(): void;
    exitCredentialEntry(): void;
    isCredentialEntryActive(): boolean;
    recordStep(name: string, detail?: Record<string, unknown>): void;
    recordKeystroke(value: string): void;
    recordInputValue(selector: string, value: string): void;
    recordNetwork(entry: {
      url: string;
      method: string;
      status: number;
      headers?: Record<string, string>;
      body?: string;
    }): void;
    recordConsole(level: 'log' | 'info' | 'warn' | 'error', text: string): void;
    recordScreenshotRef(digest: string): void;
    finalize(): StoredTraceEntry;
  };
  enforceRetentionPolicy(
    entries: readonly StoredTraceEntry[],
    policy: TraceRetentionPolicy,
    nowMs: number,
  ): { kept: readonly StoredTraceEntry[]; evictedIds: readonly string[] };
  exportRedactedTrace(
    entry: StoredTraceEntry,
    policy: TraceRetentionPolicy,
    extraCanaries?: readonly string[],
  ): string;
}

const baselinesPath = '../src/preview/baselines';
const redactionPath = '../src/preview/trace-redaction';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (err) {
    if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
      return err.code;
    }
    throw err;
  }
}

describe('S5.12 Pinned baselines, recorded timings, trace redaction & retention (RED until S5.16)', () => {
  test('enforces pinned baseline fields, keys deterministically, and rejects unmeasured thresholds', async () => {
    const mod = (await import(baselinesPath)) as BaselinesModule;

    const validKey: BaselineKey = {
      browserKind: 'chromium',
      browserBuild: '153.0.8010.12',
      viewportWidth: 1280,
      viewportHeight: 800,
      deviceScaleFactor: 2,
      fontSetDigest: 'a'.repeat(64),
      commitSha: 'e3c3934abcdef',
    };
    expect(mod.assertPinnedBaselineKey(validKey)).toEqual(validKey);

    const d1 = mod.hashBaselineKey(validKey);
    const d2 = mod.hashBaselineKey({ ...validKey });
    expect(d1).toBe(d2);
    expect(d1).toMatch(/^[0-9a-f]{64}$/);

    // Unpinned sets (wildcard/empty build, short commit, missing font digest) must fail closed.
    expect(codeOf(() => mod.assertPinnedBaselineKey({ ...validKey, browserBuild: 'latest' }))).toBe(
      'unpinned_baseline',
    );
    expect(codeOf(() => mod.assertPinnedBaselineKey({ ...validKey, commitSha: 'dev' }))).toBe(
      'unpinned_baseline',
    );
    expect(
      codeOf(() => mod.assertPinnedBaselineKey({ ...validKey, fontSetDigest: 'unpinned' })),
    ).toBe('unpinned_baseline');

    const store = new mod.BaselineStore();
    const timings: RunTimings = {
      totalMs: 142,
      waitForBuildMs: 10,
      emulationMs: 12,
      navigateMs: 45,
      actionsMs: 50,
      captureMs: 25,
    };
    const recorded = store.recordBaseline(validKey, timings);
    expect(store.getBaseline(recorded.digest)?.timings).toEqual(timings);

    // Refuses threshold claim without an actual measurement.
    expect(codeOf(() => store.assertMeasuredPassThreshold(undefined, 200))).toBe(
      'unmeasured_threshold',
    );
    expect(codeOf(() => store.assertMeasuredPassThreshold(Number.NaN, 200))).toBe(
      'unmeasured_threshold',
    );
    expect(store.assertMeasuredPassThreshold(142, 200).passed).toBe(true);
    expect(store.assertMeasuredPassThreshold(245, 200).passed).toBe(false);
  });

  test('disables trace recording during credential entry and scrubs synthetic canaries across artifacts', async () => {
    const mod = (await import(redactionPath)) as RedactionModule;

    const CANARY_BEARER = 'SYNTHETIC_CANARY_BEARER_9f8e7d6c';
    const CANARY_SK = 'sk-synthetic-canary-1122334455';
    const CANARY_PW = 'synthetic_pw_9988';
    const CANARY_COOKIE = 'synthetic_cookie_7766';
    const CANARY_QS = 'synthetic_qs_5544';
    const canaries = [CANARY_BEARER, CANARY_SK, CANARY_PW, CANARY_COOKIE, CANARY_QS];

    const recorder = new mod.TraceRecorder({
      traceId: 'trace-sec-1',
      extraCanaries: canaries,
      now: () => 1_763_000_000_000,
    });

    recorder.recordStep('navigate', {
      url: `http://user:${CANARY_PW}@127.0.0.1:4173/login?token=${CANARY_QS}`,
    });

    // Nested credential entry pauses all keystrokes, DOM values, headers, bodies and screenshots.
    recorder.enterCredentialEntry();
    recorder.enterCredentialEntry();
    expect(recorder.isCredentialEntryActive()).toBe(true);
    recorder.recordKeystroke(CANARY_SK);
    recorder.recordInputValue('#secret-field', CANARY_PW);
    recorder.recordNetwork({
      url: 'http://127.0.0.1:4173/auth',
      method: 'POST',
      status: 200,
      headers: {
        Authorization: `Bearer ${CANARY_BEARER}`,
        Cookie: `session=${CANARY_COOKIE}`,
      },
      body: CANARY_PW,
    });
    recorder.recordScreenshotRef('f'.repeat(64));
    recorder.exitCredentialEntry();
    expect(recorder.isCredentialEntryActive()).toBe(true);
    recorder.exitCredentialEntry();
    expect(recorder.isCredentialEntryActive()).toBe(false);

    recorder.recordConsole('warn', `Header leaked Authorization: Bearer ${CANARY_BEARER}`);
    const finalized = recorder.finalize();
    expect(finalized.redacted).toBe(true);

    for (const canary of canaries) {
      expect(finalized.serializedJson).not.toContain(canary);
    }
    expect(finalized.serializedJson).not.toContain('f'.repeat(64));
    expect(finalized.serializedJson).toContain('credential_entry_paused');
  });

  test('enforces retention policy and refuses exporting unredacted traces', async () => {
    const mod = (await import(redactionPath)) as RedactionModule;
    const policy: TraceRetentionPolicy = {
      maxAgeMs: 1000,
      maxTracesPerProfile: 2,
      maxTotalBytes: 250,
      requireRedactedBeforeExport: true,
    };

    const unredacted: StoredTraceEntry = {
      traceId: 'raw-1',
      capturedAtMs: 5000,
      byteLength: 40,
      redacted: false,
      serializedJson: '{"secret":"sk-synthetic-raw"}',
    };
    expect(codeOf(() => mod.exportRedactedTrace(unredacted, policy))).toBe(
      'unredacted_export_forbidden',
    );

    const entries: StoredTraceEntry[] = [
      {
        traceId: 'expired',
        capturedAtMs: 1000,
        byteLength: 80,
        redacted: true,
        serializedJson: '{"a":1}',
      },
      {
        traceId: 'old-over-cap',
        capturedAtMs: 4500,
        byteLength: 100,
        redacted: true,
        serializedJson: '{"a":2}',
      },
      {
        traceId: 'keep-1',
        capturedAtMs: 4700,
        byteLength: 100,
        redacted: true,
        serializedJson: '{"a":3}',
      },
      {
        traceId: 'keep-2',
        capturedAtMs: 4900,
        byteLength: 100,
        redacted: true,
        serializedJson: '{"a":4}',
      },
    ];
    const retention = mod.enforceRetentionPolicy(entries, policy, 5000);
    expect(retention.kept.map((e) => e.traceId)).toEqual(['keep-1', 'keep-2']);
    expect(retention.evictedIds).toEqual(['expired', 'old-over-cap']);
  });
});
