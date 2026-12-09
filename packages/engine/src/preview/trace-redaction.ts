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

/** Half-open `[start, end)` range of text that one `[REDACTED]` replaces. */
type Span = readonly [start: number, end: number];

/**
 * Credential patterns, each with the capture group holding the secret to remove (the surrounding
 * label, such as `password=` or `Bearer `, stays). The `d` flag exposes every group's indices so the
 * spans are read from the ORIGINAL text.
 */
const CREDENTIAL_PATTERNS: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly secretGroup: number;
}> = [
  { pattern: /(Bearer\s+)([A-Za-z0-9._~+/-]+=*)/dgi, secretGroup: 2 },
  { pattern: /\bsk-[A-Za-z0-9_-]{8,}\b/dgi, secretGroup: 0 },
  {
    pattern:
      /((?:password|passwd|secret|api[_-]?key|token|session|cookie)\s*[=:]\s*)([^\s&;,"']+)/dgi,
    secretGroup: 2,
  },
  { pattern: /(https?:\/\/[^:/\s]+:)([^@/\s]+)(@)/dgi, secretGroup: 2 },
  { pattern: /([?&](?:token|key|secret|auth|session|cookie)=)([^&\s"',}\\]+)/dgi, secretGroup: 2 },
];

/**
 * @primitive redactSensitiveText
 * @invariants Canaries and credential secrets are matched on the ORIGINAL text (every occurrence
 * of every canary, overlapping ones included), all their spans are merged, and each merged span is
 * replaced by one `[REDACTED]`. So no canary (contained in, or partially overlapping, another) can
 * split another and leave a fragment, and a canary that overlaps a credential can never remove its
 * label before the secret has been identified: when a canary reaches into a credential match, the
 * whole match is redacted. Each canary is found in O(text + canary) (KMP), canary spans are merged
 * once and overlap is queried by binary search, so the cost never becomes canaries x credentials or
 * text x canary length.
 * @consumers `TraceRecorder` (keystrokes, input values, console text, and a final pass over the
 * serialized trace), `redactRecord`, `exportRedactedTrace`, `AutoVerifyRunner` (failed-check
 * diagnostics and self-heal prompts)
 */
export function redactSensitiveText(text: string, extraCanaries: readonly string[] = []): string {
  const spans = sensitiveSpans(text, extraCanaries);
  let out = '';
  let cursor = 0;
  for (const [start, end] of spans) {
    out += `${text.slice(cursor, start)}[REDACTED]`;
    cursor = end;
  }
  return out + text.slice(cursor);
}

/**
 * Spans covering every occurrence of every canary, overlapping occurrences included. Each canary
 * is matched with Knuth-Morris-Pratt (O(text + canary), whatever the overlap: a repeated-character
 * canary inside a run of that character no longer re-searches at every position), and its
 * ascending, overlapping or touching occurrences are coalesced as they are found.
 */
function canarySpans(text: string, canaries: readonly string[]): Span[] {
  const spans: Span[] = [];
  for (const canary of canaries) {
    const m = canary.length;
    if (m === 0 || m > text.length) continue;
    const failure = new Int32Array(m);
    for (let i = 1, k = 0; i < m; i += 1) {
      while (k > 0 && canary[i] !== canary[k]) k = failure[k - 1] as number;
      if (canary[i] === canary[k]) k += 1;
      failure[i] = k;
    }
    let runStart = -1;
    let runEnd = -1;
    for (let i = 0, k = 0; i < text.length; i += 1) {
      while (k > 0 && text[i] !== canary[k]) k = failure[k - 1] as number;
      if (text[i] === canary[k]) k += 1;
      if (k === m) {
        const start = i - m + 1;
        if (runStart !== -1 && start <= runEnd) {
          runEnd = i + 1;
        } else {
          if (runStart !== -1) spans.push([runStart, runEnd]);
          runStart = start;
          runEnd = i + 1;
        }
        k = failure[k - 1] as number;
      }
    }
    if (runStart !== -1) spans.push([runStart, runEnd]);
  }
  return spans;
}

function sensitiveSpans(text: string, canaries: readonly string[]): Span[] {
  const canariesFound = mergeSpans(canarySpans(text, canaries));
  const spans: Span[] = [...canariesFound];
  for (const { pattern, secretGroup } of CREDENTIAL_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const secret = match.indices?.[secretGroup];
      if (!secret) continue;
      const full: Span = [match.index, match.index + match[0].length];
      spans.push(overlapsAny(canariesFound, full) ? full : secret);
    }
  }
  return mergeSpans(spans);
}

/** True when the span overlaps one of `sorted` (merged, disjoint, ascending). Binary search. */
function overlapsAny(sorted: readonly Span[], [start, end]: Span): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  let atOrBefore = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((sorted[mid] as Span)[0] <= start) {
      atOrBefore = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (atOrBefore >= 0 && (sorted[atOrBefore] as Span)[1] > start) return true;
  const next = sorted[atOrBefore + 1];
  return next !== undefined && next[0] < end;
}

function mergeSpans(spans: readonly Span[]): Span[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  let [start, end] = sorted[0] as Span;
  for (const [nextStart, nextEnd] of sorted.slice(1)) {
    if (nextStart <= end) {
      end = Math.max(end, nextEnd);
      continue;
    }
    merged.push([start, end]);
    start = nextStart;
    end = nextEnd;
  }
  merged.push([start, end]);
  return merged;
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
