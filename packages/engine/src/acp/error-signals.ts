/**
 * Structured, per-dialect classification of ACP agent errors (auth, rate limit, quota exhaustion).
 *
 * Each dialect declares the signals it trusts, checked in a fixed order of confidence:
 *   1. JSON-RPC error codes that are decisive for that dialect;
 *   2. structured `error.data` (HTTP status, provider error kind/name, boolean flags, retry hints);
 *   3. message patterns, only as a last resort and optionally scoped to specific codes.
 * Anything that matches no signal stays an ordinary agent error, so an unknown provider degrades
 * to "show the agent's message" instead of a misleading sign-in prompt or retry loop.
 *
 * @primitive AcpErrorSignals
 * @invariants
 * - A bare JSON-RPC `-32000` is never auth by itself; only ACP's "Authentication required" text
 *   on `-32000`, a `401`, or structured auth data count for provider-neutral dialects.
 * - Quota exhaustion is checked before rate limits; message patterns only after structured signals.
 * - Pure and synchronous: no I/O, no throwing on malformed `error.data`.
 * @consumers `AcpDialect` implementations in `acp/dialects.ts`, `AcpAdapter` (via `isAuthRequired`)
 */

import type { AcpAgentError } from './transport/errors';

/** A message pattern used only when no structured signal matched; `codes` scopes it to those codes. */
export interface MessageSignal {
  readonly pattern: RegExp;
  readonly codes?: readonly number[];
}

export interface ErrorSignalSpec {
  /** JSON-RPC error codes that by themselves decide the classification. */
  readonly codes?: readonly number[];
  /** HTTP statuses read from `error.data` (see `readHttpStatuses`). */
  readonly httpStatuses?: readonly number[];
  /** Provider error kinds read from `error.data` (`errorName`, `type`, `reason`, `status`, ...). */
  readonly dataKinds?: readonly (string | RegExp)[];
  /** Keys in `error.data` whose value `true` decides the classification (e.g. `authRequired`). */
  readonly dataFlags?: readonly string[];
  /** Exact-key matches in `error.data` (e.g. `{ service: ['session'] }`) for dialect-specific fields. */
  readonly dataFields?: Readonly<Record<string, readonly (string | RegExp)[]>>;
  /** Last-resort message patterns. */
  readonly messages?: readonly MessageSignal[];
}

export interface DialectErrorSignals {
  readonly auth: ErrorSignalSpec;
  /** Retryable throttling. A retry-after hint in `error.data` also counts as a rate-limit signal. */
  readonly rateLimit: ErrorSignalSpec;
  /** Non-resetting quota/billing failures: retrying will not help. Checked before `rateLimit`. */
  readonly quotaExhausted: ErrorSignalSpec;
  /** Other provider-side failures (upstream service errors) that are not the agent's fault. */
  readonly providerFailure?: ErrorSignalSpec;
}

export type AcpFailureKind = 'rate_limit' | 'provider_failure' | 'unknown';

export interface AcpFailureClassification {
  readonly kind: AcpFailureKind;
  /** Set when the error was a non-resetting quota/billing failure (always `provider_failure`). */
  readonly quotaExhausted?: boolean;
  /** Retry hint in milliseconds when the provider supplied one. */
  readonly retryAfterMs?: number;
}

type Rec = Readonly<Record<string, unknown>>;

function asRecord(value: unknown): Rec | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Rec)
    : undefined;
}

/** `error.data` plus a nested `error.data.error` object (Google/Anthropic/OpenAI style bodies). */
function dataLayers(data: unknown): Rec[] {
  const top = asRecord(data);
  if (!top) return [];
  const layers: Rec[] = [top];
  const nested = asRecord(top.error);
  if (nested) layers.push(nested);
  const response = asRecord(top.response);
  if (response) layers.push(response);
  return layers;
}

function isHttpStatus(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 100 && n <= 599;
}

/** Reads HTTP statuses from `status`, `statusCode`, `httpStatus`, `http_status`, and numeric `code`. */
export function readHttpStatuses(data: unknown): number[] {
  const out: number[] = [];
  for (const layer of dataLayers(data)) {
    for (const key of ['status', 'statusCode', 'httpStatus', 'http_status', 'code']) {
      const v = layer[key];
      if (isHttpStatus(v)) out.push(v);
    }
  }
  return out;
}

/** Reads string error kinds such as `errorName`, `type`, `reason`, a string `status` or `code`. */
export function readDataKinds(data: unknown): string[] {
  const out: string[] = [];
  for (const layer of dataLayers(data)) {
    for (const key of ['errorName', 'name', 'type', 'reason', 'kind', 'status', 'code']) {
      const v = layer[key];
      if (typeof v === 'string' && v.length > 0 && v.length <= 128) out.push(v);
    }
  }
  return out;
}

function parseDurationMs(value: unknown, unitMs: number): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value * unitMs);
  }
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  // Google RPC `RetryInfo.retryDelay` style: "12s" / "1.5s" / "250ms".
  const withUnit = /^(\d+(?:\.\d+)?)\s*(ms|s)$/i.exec(text);
  if (withUnit?.[1] && withUnit[2]) {
    const n = Number(withUnit[1]);
    return Math.round(withUnit[2].toLowerCase() === 'ms' ? n : n * 1000);
  }
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    return Math.round(Number(text) * unitMs);
  }
  return undefined;
}

/**
 * Extracts a retry hint (ms) from `error.data`: `retryAfterMs`, `retryAfter`/`retry_after`
 * (seconds), `retryDelay`, a `retry-after` header, or a Google `RetryInfo` detail entry.
 */
export function readRetryAfterMs(data: unknown): number | undefined {
  for (const layer of dataLayers(data)) {
    const ms = parseDurationMs(layer.retryAfterMs ?? layer.retry_after_ms, 1);
    if (ms !== undefined) return ms;
    const secs = parseDurationMs(layer.retryAfter ?? layer.retry_after ?? layer.retryDelay, 1000);
    if (secs !== undefined) return secs;
    const headers = asRecord(layer.headers);
    if (headers) {
      const header = parseDurationMs(headers['retry-after'] ?? headers['Retry-After'], 1000);
      if (header !== undefined) return header;
    }
    if (Array.isArray(layer.details)) {
      for (const detail of layer.details) {
        const d = asRecord(detail);
        const delay = d ? parseDurationMs(d.retryDelay, 1000) : undefined;
        if (delay !== undefined) return delay;
      }
    }
  }
  return undefined;
}

function kindMatches(kind: string, wanted: string | RegExp): boolean {
  return typeof wanted === 'string'
    ? kind.toLowerCase() === wanted.toLowerCase()
    : wanted.test(kind);
}

/** Structured (non-message) match: codes, HTTP statuses, data kinds, data flags. */
function matchesStructured(error: AcpAgentError, spec: ErrorSignalSpec): boolean {
  if (spec.codes?.includes(error.code)) return true;
  if (spec.httpStatuses?.length) {
    const statuses = readHttpStatuses(error.data);
    if (statuses.some((s) => spec.httpStatuses?.includes(s))) return true;
  }
  if (spec.dataKinds?.length) {
    const kinds = readDataKinds(error.data);
    if (kinds.some((k) => spec.dataKinds?.some((w) => kindMatches(k, w)))) return true;
  }
  if (spec.dataFlags?.length) {
    for (const layer of dataLayers(error.data)) {
      if (spec.dataFlags.some((flag) => layer[flag] === true)) return true;
    }
  }
  if (spec.dataFields) {
    for (const layer of dataLayers(error.data)) {
      for (const [key, wanted] of Object.entries(spec.dataFields)) {
        const v = layer[key];
        if (typeof v === 'string' && wanted.some((w) => kindMatches(v, w))) return true;
      }
    }
  }
  return false;
}

function matchesMessage(error: AcpAgentError, spec: ErrorSignalSpec): boolean {
  return (
    spec.messages?.some(
      (m) =>
        (m.codes === undefined || m.codes.includes(error.code)) && m.pattern.test(error.message),
    ) ?? false
  );
}

/** True when `error` carries one of the dialect's auth signals (structured first, message last). */
export function matchesAuth(error: AcpAgentError, signals: DialectErrorSignals): boolean {
  return matchesStructured(error, signals.auth) || matchesMessage(error, signals.auth);
}

/**
 * Classifies a prompt failure. Order: quota exhaustion (structured, then message) so billing
 * failures never enter a retry loop; then rate limit (structured or retry hint, then message);
 * then provider failure; otherwise `unknown`.
 */
export function classifyFailure(
  error: AcpAgentError,
  signals: DialectErrorSignals,
): AcpFailureClassification {
  if (matchesStructured(error, signals.quotaExhausted)) {
    return { kind: 'provider_failure', quotaExhausted: true };
  }
  const retryAfterMs = readRetryAfterMs(error.data);
  const withRetry = retryAfterMs !== undefined ? { retryAfterMs } : {};
  if (matchesStructured(error, signals.rateLimit)) {
    return { kind: 'rate_limit', ...withRetry };
  }
  if (matchesMessage(error, signals.quotaExhausted)) {
    return { kind: 'provider_failure', quotaExhausted: true };
  }
  if (retryAfterMs !== undefined || matchesMessage(error, signals.rateLimit)) {
    return { kind: 'rate_limit', ...withRetry };
  }
  if (
    signals.providerFailure &&
    (matchesStructured(error, signals.providerFailure) ||
      matchesMessage(error, signals.providerFailure))
  ) {
    return { kind: 'provider_failure' };
  }
  return { kind: 'unknown' };
}

/** ACP's own auth-required error: `-32000` with the SDK's canonical "Authentication required" text. */
export const ACP_AUTH_REQUIRED_MESSAGE: MessageSignal = {
  pattern: /^\s*auth(?:entication)?[ _-]required\b/i,
  codes: [-32000],
};

/** Provider-neutral signals every dialect starts from. */
export const BASE_AUTH_SIGNALS: ErrorSignalSpec = {
  codes: [401],
  httpStatuses: [401],
  dataKinds: [
    'auth_required',
    'authentication_required',
    'unauthenticated',
    'authentication_error',
  ],
  dataFlags: ['authRequired', 'auth_required'],
  messages: [ACP_AUTH_REQUIRED_MESSAGE],
};

export const BASE_RATE_LIMIT_SIGNALS: ErrorSignalSpec = {
  codes: [429],
  httpStatuses: [429],
  dataKinds: ['rate_limit', 'rate_limited', 'rate_limit_error', 'too_many_requests'],
};

export const BASE_QUOTA_EXHAUSTED_SIGNALS: ErrorSignalSpec = {
  codes: [402],
  httpStatuses: [402],
  dataKinds: ['insufficient_quota', 'billing_error', 'payment_required'],
};

/** Merges spec lists so dialects can extend the base signals without restating them. */
export function extendSignals(base: ErrorSignalSpec, extra: ErrorSignalSpec): ErrorSignalSpec {
  return {
    codes: [...(base.codes ?? []), ...(extra.codes ?? [])],
    httpStatuses: [...(base.httpStatuses ?? []), ...(extra.httpStatuses ?? [])],
    dataKinds: [...(base.dataKinds ?? []), ...(extra.dataKinds ?? [])],
    dataFlags: [...(base.dataFlags ?? []), ...(extra.dataFlags ?? [])],
    ...(base.dataFields || extra.dataFields
      ? { dataFields: { ...base.dataFields, ...extra.dataFields } }
      : {}),
    messages: [...(base.messages ?? []), ...(extra.messages ?? [])],
  };
}
