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

/** Scrubs credentials, cookies, basic-auth URLs and canary tokens from text. */
export function redactSensitiveText(text: string, extraCanaries: readonly string[] = []): string {
  let out = text;
  for (const canary of extraCanaries) {
    if (canary.length > 0) {
      out = out.split(canary).join('[REDACTED]');
    }
  }
  for (const [pattern, replacement] of REDACTION_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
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

/** One secret span replaced by {@link maskSecretsWithPlaceholders}. */
export interface SecretMaskFinding {
  readonly ruleId: string;
  readonly placeholder: string;
  readonly line: number;
}

interface PlaceholderRule {
  readonly id: string;
  readonly pattern: RegExp;
  /** Capture group holding the secret value (0 = whole match). */
  readonly group: number;
}

/**
 * Same credential shapes as `REDACTION_RULES`, plus well-known token formats, expressed with the
 * secret value in its own capture group so it can be hashed. Multi-line private keys run last so
 * line numbers of earlier findings stay exact.
 */
const PLACEHOLDER_RULES: readonly PlaceholderRule[] = [
  { id: 'bearer-token', pattern: /(Bearer\s+)([A-Za-z0-9._~+/-]{8,}=*)/gi, group: 2 },
  { id: 'sk-api-key', pattern: /\b(sk-[A-Za-z0-9_-]{8,})\b/g, group: 1 },
  { id: 'github-token', pattern: /\b(gh[pousr]_[A-Za-z0-9]{30,})\b/g, group: 1 },
  { id: 'aws-access-key', pattern: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/g, group: 1 },
  { id: 'slack-token', pattern: /\b(xox[abprs]-[A-Za-z0-9-]{10,})\b/g, group: 1 },
  { id: 'google-api-key', pattern: /\b(AIza[0-9A-Za-z_-]{35})\b/g, group: 1 },
  {
    id: 'credential-assignment',
    pattern:
      /((?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|token|session|cookie)["']?\s*[=:]\s*["']?)([^\s&;,"'{}]{6,})/gi,
    group: 2,
  },
  {
    id: 'credential-query-param',
    pattern: /([?&](?:token|key|secret|auth|session|cookie)=)([^&\s"',}\\]{6,})/gi,
    group: 2,
  },
  { id: 'basic-auth-url', pattern: /(https?:\/\/[^:/\s]+:)([^@/\s]+)(@)/gi, group: 2 },
  {
    id: 'private-key',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    group: 0,
  },
];

const PLACEHOLDER_RE = /^\{\{API_KEY_[0-9a-f]{8}\}\}$/;

/** Offsets where each line of `text` starts (index once per rule pass, not per finding). */
function indexLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

/** 1-based line containing `offset` (binary search over {@link indexLineStarts}). */
function lineAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((starts[mid] ?? 0) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function secretPlaceholder(value: string): string {
  const hash = new Bun.CryptoHasher('sha256').update(value).digest('hex').slice(0, 8);
  return `{{API_KEY_${hash}}}`;
}

/**
 * @primitive maskSecretsWithPlaceholders (deterministic outbound secret masker)
 * @invariants
 * - Zero dependencies (no secretlint): reuses the `redactSensitiveText` credential shapes plus
 *   well-known token formats, so `bun build --compile` stays lean.
 * - Deterministic: the same secret always masks to the same `{{API_KEY_<sha256[0..8]>}}`
 *   placeholder, so diffs and repeated attachments stay stable and the model can still tell two
 *   different secrets apart without ever seeing either.
 * - Idempotent: already-masked placeholders are never re-masked.
 * - Findings carry rule id, placeholder and 1-based line only, never the secret value.
 * @consumers `ComposerMentionResolver` (`!file`, `!terminal` attachment scanning),
 *   `packages/engine/test/composer-grammar-queue.test.ts`
 */
export function maskSecretsWithPlaceholders(text: string): {
  readonly text: string;
  readonly findings: readonly SecretMaskFinding[];
} {
  let out = text;
  const findings: SecretMaskFinding[] = [];
  for (const rule of PLACEHOLDER_RULES) {
    const lineStarts = indexLineStarts(out);
    out = out.replace(rule.pattern, (...args: unknown[]) => {
      const match = args[0] as string;
      const offset = args.find((a, i) => i > 0 && typeof a === 'number') as number;
      const secret = rule.group === 0 ? match : ((args[rule.group] as string | undefined) ?? '');
      if (!secret || PLACEHOLDER_RE.test(secret)) return match;
      const placeholder = secretPlaceholder(secret);
      const line = lineAt(lineStarts, offset);
      findings.push({ ruleId: rule.id, placeholder, line });
      if (rule.group === 0) return placeholder;
      const groups = args.slice(
        1,
        args.findIndex((a, i) => i > 0 && typeof a === 'number'),
      );
      return groups
        .map((g, i) => (i + 1 === rule.group ? placeholder : ((g as string | undefined) ?? '')))
        .join('');
    });
  }
  return { text: out, findings };
}
