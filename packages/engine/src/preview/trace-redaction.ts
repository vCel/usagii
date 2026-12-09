import type { TraceRetentionPolicy } from '@usagii/shared';

export type RedactionErrorCode = 'unredacted_export_forbidden';

export class RedactionError extends Error {
  readonly code: RedactionErrorCode;

  constructor(code: RedactionErrorCode, message: string) {
    super(message);
    this.name = 'RedactionError';
    this.code = code;
  }
}

const REDACTION_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]'],
  [
    /((?:password|passwd|secret|api[_-]?key|token|session|cookie)\s*[=:]\s*)([^\s&;,"']+)/gi,
    '$1[REDACTED]',
  ],
  [/(https?:\/\/[^:/\s]+:)([^@/\s]+)(@)/gi, '$1[REDACTED]$3'],
  [/([?&](?:token|key|secret|auth|session|cookie)=)([^&\s"',}\\]+)/gi, '$1[REDACTED]'],
];

/**
 * Scrubs credentials, cookies, basic-auth URLs and canary tokens from text.
 *
 * Canaries are matched on the original text: every occurrence of every canary (overlapping ones
 * included) becomes an interval, overlapping or adjacent intervals are merged, and each merged
 * span is replaced by one `[REDACTED]`. So no canary (contained in, or partially overlapping,
 * another) can split another and leave a fragment of it in the output.
 */
export function redactSensitiveText(text: string, extraCanaries: readonly string[] = []): string {
  let out = redactCanaries(text, extraCanaries);
  for (const [pattern, replacement] of REDACTION_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function redactCanaries(text: string, canaries: readonly string[]): string {
  const spans: Array<[number, number]> = [];
  for (const canary of canaries) {
    if (canary.length === 0) continue;
    for (let at = text.indexOf(canary); at !== -1; at = text.indexOf(canary, at + 1)) {
      spans.push([at, at + canary.length]);
    }
  }
  if (spans.length === 0) return text;
  spans.sort((a, b) => a[0] - b[0]);
  let out = '';
  let cursor = 0;
  let [start, end] = spans[0] as [number, number];
  for (let i = 1; i <= spans.length; i += 1) {
    const next = spans[i];
    if (next && next[0] <= end) {
      end = Math.max(end, next[1]);
      continue;
    }
    out += `${text.slice(cursor, start)}[REDACTED]`;
    cursor = end;
    if (next) [start, end] = next;
  }
  return out + text.slice(cursor);
}

/** Recursively redacts strings inside arrays and objects without mutating inputs. */
export function redactRecord<T>(value: T, extraCanaries: readonly string[] = []): T {
  if (typeof value === 'string') {
    return redactSensitiveText(value, extraCanaries) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactRecord(item, extraCanaries)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(?:authorization|cookie|secret|password|passwd|api.?key|token)/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactRecord(v, extraCanaries);
      }
    }
    return out as T;
  }
  return value;
}

export interface StoredTraceEntry {
  readonly traceId: string;
  readonly capturedAtMs: number;
  readonly byteLength: number;
  readonly redacted: boolean;
  readonly serializedJson: string;
}

interface TraceEvent {
  readonly kind: 'step' | 'keystroke' | 'input' | 'network' | 'console' | 'screenshot' | 'marker';
  readonly timestampMs: number;
  readonly data: Record<string, unknown>;
}

/**
 * Records redacted E2E trace events and suspends capture during credential entry windows.
 */
export class TraceRecorder {
  private readonly traceId: string;
  private readonly extraCanaries: readonly string[];
  private readonly now: () => number;
  private readonly events: TraceEvent[] = [];
  private credentialDepth = 0;

  constructor(options: {
    readonly traceId: string;
    readonly extraCanaries?: readonly string[];
    readonly now?: () => number;
  }) {
    this.traceId = options.traceId;
    this.extraCanaries = options.extraCanaries ?? [];
    this.now = options.now ?? Date.now;
  }

  enterCredentialEntry(): void {
    if (this.credentialDepth === 0) {
      this.events.push({
        kind: 'marker',
        timestampMs: this.now(),
        data: { event: 'credential_entry_paused' },
      });
    }
    this.credentialDepth += 1;
  }

  exitCredentialEntry(): void {
    if (this.credentialDepth > 0) {
      this.credentialDepth -= 1;
      if (this.credentialDepth === 0) {
        this.events.push({
          kind: 'marker',
          timestampMs: this.now(),
          data: { event: 'credential_entry_resumed' },
        });
      }
    }
  }

  isCredentialEntryActive(): boolean {
    return this.credentialDepth > 0;
  }

  recordStep(name: string, detail: Record<string, unknown> = {}): void {
    this.events.push({
      kind: 'step',
      timestampMs: this.now(),
      data: { name, detail: redactRecord(detail, this.extraCanaries) },
    });
  }

  recordKeystroke(value: string): void {
    if (this.credentialDepth > 0) return;
    this.events.push({
      kind: 'keystroke',
      timestampMs: this.now(),
      data: { value: redactSensitiveText(value, this.extraCanaries) },
    });
  }

  recordInputValue(selector: string, value: string): void {
    if (this.credentialDepth > 0) return;
    this.events.push({
      kind: 'input',
      timestampMs: this.now(),
      data: { selector, value: redactSensitiveText(value, this.extraCanaries) },
    });
  }

  recordNetwork(entry: {
    url: string;
    method: string;
    status: number;
    headers?: Record<string, string>;
    body?: string;
  }): void {
    if (this.credentialDepth > 0) return;
    this.events.push({
      kind: 'network',
      timestampMs: this.now(),
      data: redactRecord(entry, this.extraCanaries),
    });
  }

  recordConsole(level: 'log' | 'info' | 'warn' | 'error', text: string): void {
    if (this.credentialDepth > 0) return;
    this.events.push({
      kind: 'console',
      timestampMs: this.now(),
      data: { level, text: redactSensitiveText(text, this.extraCanaries) },
    });
  }

  recordScreenshotRef(digest: string): void {
    if (this.credentialDepth > 0) return;
    this.events.push({
      kind: 'screenshot',
      timestampMs: this.now(),
      data: { digest },
    });
  }

  finalize(): StoredTraceEntry {
    const serializedJson = redactSensitiveText(
      JSON.stringify({ traceId: this.traceId, events: this.events }),
      this.extraCanaries,
    );
    return {
      traceId: this.traceId,
      capturedAtMs: this.now(),
      byteLength: new TextEncoder().encode(serializedJson).byteLength,
      redacted: true,
      serializedJson,
    };
  }
}

/** Enforces profile trace retention age, count, and total byte caps. */
export function enforceRetentionPolicy(
  entries: readonly StoredTraceEntry[],
  policy: TraceRetentionPolicy,
  nowMs: number,
): { kept: readonly StoredTraceEntry[]; evictedIds: readonly string[] } {
  const evictedIds: string[] = [];
  const fresh: StoredTraceEntry[] = [];

  for (const entry of entries) {
    if (nowMs - entry.capturedAtMs > policy.maxAgeMs) {
      evictedIds.push(entry.traceId);
    } else {
      fresh.push(entry);
    }
  }

  // Sort oldest-first for eviction while keeping chronological order in `kept`.
  const ordered = [...fresh].sort((a, b) => a.capturedAtMs - b.capturedAtMs);
  let totalBytes = ordered.reduce((sum, item) => sum + item.byteLength, 0);

  while (ordered.length > policy.maxTracesPerProfile || totalBytes > policy.maxTotalBytes) {
    const removed = ordered.shift();
    if (!removed) break;
    totalBytes -= removed.byteLength;
    evictedIds.push(removed.traceId);
  }

  return { kept: ordered, evictedIds };
}

/** Refuses unredacted trace export and applies final redaction pass before returning payload. */
export function exportRedactedTrace(
  entry: StoredTraceEntry,
  policy: TraceRetentionPolicy,
  extraCanaries: readonly string[] = [],
): string {
  if (policy.requireRedactedBeforeExport && !entry.redacted) {
    throw new RedactionError('unredacted_export_forbidden', 'cannot export an unredacted trace');
  }
  return redactSensitiveText(entry.serializedJson, extraCanaries);
}
