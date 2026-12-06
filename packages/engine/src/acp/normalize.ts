import { z } from 'zod';
import type { AdapterEvent, UsageReport } from '../adapters/contract';

const MAX_TOOL_SUMMARY_BYTES = 4096;
/** Cap for the full tool output carried next to the compact summary (head + tail kept beyond it). */
export const MAX_TOOL_OUTPUT_BYTES = 256 * 1024;

function utf8HeadEnd(buf: Buffer, end: number): number {
  let e = Math.max(0, Math.min(end, buf.length));
  while (e > 0 && e < buf.length && ((buf[e] ?? 0) & 0xc0) === 0x80) e -= 1;
  return e;
}

function utf8TailStart(buf: Buffer, start: number): number {
  let s = Math.max(0, Math.min(start, buf.length));
  while (s < buf.length && ((buf[s] ?? 0) & 0xc0) === 0x80) s += 1;
  return s;
}

/**
 * Bounds a tool output to `maxBytes` (UTF-8). Beyond the cap it keeps the head and the tail, which
 * hold the command echo and the final error/exit lines, joined by a marker naming the cut size.
 * Never splits a multi-byte character.
 */
export function capToolOutput(raw: string, maxBytes = MAX_TOOL_OUTPUT_BYTES): string {
  if (raw.length <= maxBytes / 4 || Buffer.byteLength(raw, 'utf8') <= maxBytes) {
    return raw;
  }
  const buf = Buffer.from(raw, 'utf8');
  const budget = Math.max(0, maxBytes - 64);
  const headEnd = utf8HeadEnd(buf, Math.floor(budget / 2));
  const tailStart = utf8TailStart(buf, buf.length - (budget - headEnd));
  const cut = tailStart - headEnd;
  return `${buf.subarray(0, headEnd).toString('utf8')}\n… [${cut} bytes truncated] …\n${buf
    .subarray(tailStart)
    .toString('utf8')}`;
}

/** Redacts local filesystem paths without trimming whitespace or truncating. */
export function redactLocalPaths(raw: string): string {
  const withoutWin = raw.replace(/[A-Za-z]:\\[^\s"'`<>|)\]]+/g, '[path]');
  const withoutUnc = withoutWin.replace(/\\\\[^\s"'`<>|)\]]+/g, '[path]');
  return withoutUnc.replace(
    /\/(?:Users|home|mnt|tmp|var|etc|opt|usr|Volumes|private)\/[^\s"'`<>|)\]]+/g,
    '[path]',
  );
}

/** Strips local filesystem paths so tool summaries never leak OS paths to UI/FTS (R9). */
export function sanitizeToolText(raw: string): string {
  const trimmed = redactLocalPaths(raw).trim();
  const encoder = new TextEncoder();
  const bytes = encoder.encode(trimmed);
  if (bytes.length <= MAX_TOOL_SUMMARY_BYTES) {
    return trimmed;
  }
  return new TextDecoder().decode(bytes.subarray(0, MAX_TOOL_SUMMARY_BYTES));
}

function safePathLabel(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const isAbsolute =
    /^[A-Za-z]:/.test(trimmed) || trimmed.startsWith('\\\\') || trimmed.startsWith('/');
  if (isAbsolute) {
    return trimmed.split(/[\\/]/).filter(Boolean).at(-1) || undefined;
  }
  return trimmed;
}

function extractCommandText(value: unknown): string {
  if (typeof value === 'string') return sanitizeToolText(value);
  if (Array.isArray(value)) {
    const parts = value.filter(
      (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
    );
    if (parts.length > 0) return sanitizeToolText(parts.join(' '));
  }
  return '';
}

function extractToolMetadata(
  locations: unknown[] | undefined,
  rawInput: unknown,
): {
  paths?: readonly string[];
  urls?: readonly string[];
  query?: string;
  command?: string;
  description?: string;
} {
  const input =
    typeof rawInput === 'object' && rawInput !== null
      ? (rawInput as Record<string, unknown>)
      : undefined;
  const stringItems = (value: unknown): string[] =>
    (Array.isArray(value) ? value : [value]).filter(
      (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
    );

  const locationPaths = (locations ?? []).flatMap((entry) => {
    if (typeof entry === 'string') return [entry];
    if (typeof entry === 'object' && entry !== null) {
      const path = (entry as Record<string, unknown>).path;
      if (typeof path === 'string') return [path];
    }
    return [];
  });

  const paths = [
    ...new Set(
      [
        ...locationPaths,
        ...stringItems(input?.path),
        ...stringItems(input?.filePath),
        ...stringItems(input?.paths),
      ]
        .map((entry) => safePathLabel(entry))
        .filter((entry): entry is string => entry !== undefined),
    ),
  ];

  const urls = [
    ...new Set(
      [...stringItems(input?.url), ...stringItems(input?.urls)]
        .map((entry) => entry.trim())
        .filter((entry) => entry.startsWith('http://') || entry.startsWith('https://')),
    ),
  ];

  const rawQuery = typeof input?.query === 'string' ? sanitizeToolText(input.query) : '';
  const rawCommand =
    extractCommandText(input?.command) ||
    extractCommandText(input?.cmd) ||
    (typeof input?.script === 'string' ? sanitizeToolText(input.script) : '');
  const rawDescSource =
    typeof input?.description === 'string'
      ? input.description
      : typeof input?.purpose === 'string'
        ? input.purpose
        : typeof input?.reason === 'string'
          ? input.reason
          : '';
  const rawDescription = rawDescSource ? sanitizeToolText(rawDescSource) : '';

  return {
    ...(paths.length > 0 ? { paths } : {}),
    ...(urls.length > 0 ? { urls } : {}),
    ...(rawQuery ? { query: rawQuery } : {}),
    ...(rawCommand ? { command: rawCommand } : {}),
    ...(rawDescription ? { description: rawDescription } : {}),
  };
}

const textChunkSchema = z.looseObject({
  sessionUpdate: z.enum(['agent_message_chunk', 'agent_thought_chunk']),
  content: z
    .looseObject({
      type: z.string().optional(),
      text: z.string().optional(),
    })
    .optional(),
});

const toolStatusSchema = z
  .enum(['pending', 'in_progress', 'completed', 'failed'])
  .catch('in_progress');

const toolCallSchema = z.looseObject({
  sessionUpdate: z.literal('tool_call'),
  toolCallId: z.string().min(1).max(128),
  title: z.string().optional(),
  kind: z.string().optional(),
  status: toolStatusSchema.optional(),
  locations: z.array(z.unknown()).optional(),
  rawInput: z.unknown().optional(),
});

const toolCallUpdateSchema = z.looseObject({
  sessionUpdate: z.literal('tool_call_update'),
  toolCallId: z.string().min(1).max(128),
  title: z.string().optional(),
  kind: z.string().optional(),
  status: toolStatusSchema.optional(),
  rawOutput: z.unknown().optional(),
  locations: z.array(z.unknown()).optional(),
  rawInput: z.unknown().optional(),
});

const planSchema = z.looseObject({
  sessionUpdate: z.literal('plan'),
  entries: z.array(
    z.looseObject({
      content: z.string().min(1),
      status: z.enum(['pending', 'in_progress', 'completed']).catch('pending'),
      priority: z.enum(['high', 'medium', 'low']).catch('medium'),
    }),
  ),
});

const sessionUpdateEnvelopeSchema = z.looseObject({
  sessionId: z.string().min(1).max(128).optional(),
  update: z.looseObject({
    sessionUpdate: z.string().min(1).max(128),
  }),
});

export interface NormalizeCounters {
  tokenIndex: number;
  ordinal: number;
}

/**
 * Full output (capped, path-redacted) only when it adds something over the compact summary, so
 * short outputs are not stored twice.
 */
function fullOutputField(
  full: string | undefined,
  summary: string | undefined,
): { output?: string } {
  if (full === undefined || full.trim().length === 0) return {};
  // Redact first, then cap, so redaction can never push the stored output past the cap.
  const output = capToolOutput(redactLocalPaths(full));
  return output.trim() === summary ? {} : { output };
}

function summarizeRawOutput(rawOutput: unknown): {
  summary?: string;
  output?: string;
  exitCode?: number;
} {
  if (typeof rawOutput === 'string') {
    const clean = sanitizeToolText(rawOutput);
    return clean ? { summary: clean, ...fullOutputField(rawOutput, clean) } : {};
  }
  if (typeof rawOutput === 'object' && rawOutput !== null) {
    const rec = rawOutput as Record<string, unknown>;
    const exitCode =
      typeof rec.exitCode === 'number' && Number.isInteger(rec.exitCode) ? rec.exitCode : undefined;
    const rawStr =
      typeof rec.outputSummary === 'string'
        ? rec.outputSummary
        : typeof rec.output === 'string'
          ? rec.output
          : undefined;
    const fullStr =
      typeof rec.outputFull === 'string'
        ? rec.outputFull
        : typeof rec.output === 'string'
          ? rec.output
          : undefined;
    const clean = rawStr ? sanitizeToolText(rawStr) : undefined;
    return {
      ...(clean ? { summary: clean, ...fullOutputField(fullStr, clean) } : {}),
      ...(exitCode !== undefined ? { exitCode } : {}),
    };
  }
  return {};
}

/**
 * Maps an ACP `session/update` notification into canonical `AdapterEvent`s (R6).
 * Unrecognized update variants become an explicit `unknown_update` with variant name only.
 */
export function normalizeSessionUpdate(
  params: unknown,
  counters: NormalizeCounters,
  fallbackSessionId = 'acp-session',
): AdapterEvent | null {
  const envelope = sessionUpdateEnvelopeSchema.safeParse(params);
  if (!envelope.success) {
    return null;
  }
  const sessionId = envelope.data.sessionId ?? fallbackSessionId;
  const rawUpdate = envelope.data.update;
  const variant = rawUpdate.sessionUpdate;

  if (variant === 'agent_message_chunk') {
    const parsed = textChunkSchema.safeParse(rawUpdate);
    const text = parsed.success ? parsed.data.content?.text : undefined;
    if (typeof text !== 'string' || text.length === 0) return null;
    const contentType = parsed.success ? parsed.data.content?.type?.toLowerCase() : undefined;
    if (contentType === 'thought' || contentType === 'thinking' || contentType === 'reasoning') {
      const ordinal = counters.ordinal;
      counters.ordinal += 1;
      return { kind: 'thought', text: redactLocalPaths(text), ordinal };
    }
    const idx = counters.tokenIndex;
    counters.tokenIndex += 1;
    return { kind: 'text', text, tokenIndex: idx };
  }

  if (variant === 'agent_thought_chunk') {
    const parsed = textChunkSchema.safeParse(rawUpdate);
    const text = parsed.success ? parsed.data.content?.text : undefined;
    if (typeof text !== 'string' || text.length === 0) return null;
    const ordinal = counters.ordinal;
    counters.ordinal += 1;
    return { kind: 'thought', text: redactLocalPaths(text), ordinal };
  }

  if (variant === 'tool_call') {
    const parsed = toolCallSchema.safeParse(rawUpdate);
    if (!parsed.success) return null;
    const ordinal = counters.ordinal;
    counters.ordinal += 1;
    const meta = extractToolMetadata(parsed.data.locations, parsed.data.rawInput);
    return {
      kind: 'tool_call',
      sessionId,
      toolCallId: parsed.data.toolCallId,
      ordinal,
      title: sanitizeToolText(parsed.data.title ?? parsed.data.toolCallId),
      toolKind: parsed.data.kind ?? 'other',
      status: parsed.data.status ?? 'in_progress',
      ...meta,
    };
  }

  if (variant === 'tool_call_update') {
    const parsed = toolCallUpdateSchema.safeParse(rawUpdate);
    if (!parsed.success) return null;
    const ordinal = counters.ordinal;
    counters.ordinal += 1;
    const out = summarizeRawOutput(parsed.data.rawOutput);
    const meta = extractToolMetadata(parsed.data.locations, parsed.data.rawInput);
    const title =
      typeof parsed.data.title === 'string' && parsed.data.title.trim().length > 0
        ? sanitizeToolText(parsed.data.title)
        : undefined;
    return {
      kind: 'tool_call_update',
      sessionId,
      toolCallId: parsed.data.toolCallId,
      ordinal,
      status: parsed.data.status ?? 'in_progress',
      ...(title ? { title } : {}),
      ...out,
      ...meta,
    };
  }

  if (variant === 'plan') {
    const parsed = planSchema.safeParse(rawUpdate);
    if (!parsed.success) return null;
    const ordinal = counters.ordinal;
    counters.ordinal += 1;
    return {
      kind: 'plan',
      sessionId,
      ordinal,
      entries: parsed.data.entries.map((entry) => ({
        content: sanitizeToolText(entry.content),
        status: entry.status,
        priority: entry.priority,
      })),
    };
  }

  const ordinal = counters.ordinal;
  counters.ordinal += 1;
  return { kind: 'unknown_update', sessionId, ordinal, variant };
}

const usageSchema = z.looseObject({
  usage: z
    .looseObject({
      inputTokens: z.number().int().nonnegative().optional(),
      outputTokens: z.number().int().nonnegative().optional(),
      cacheReadTokens: z.number().int().nonnegative().optional(),
      cacheWriteTokens: z.number().int().nonnegative().optional(),
      cachedTokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

/** Extracts reported usage when provided by the ACP peer, otherwise marks `unavailable` honestly (R19). */
export function extractUsageReport(promptResult: unknown): UsageReport {
  const parsed = usageSchema.safeParse(promptResult);
  const usage = parsed.success ? parsed.data.usage : undefined;
  if (usage && typeof usage.inputTokens === 'number' && typeof usage.outputTokens === 'number') {
    const cacheReadTokens = usage.cacheReadTokens ?? usage.cachedTokens;
    return {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      ...(typeof cacheReadTokens === 'number' ? { cacheReadTokens } : {}),
      ...(typeof usage.cacheWriteTokens === 'number'
        ? { cacheWriteTokens: usage.cacheWriteTokens }
        : {}),
      provenance: 'reported',
    };
  }
  return {
    inputTokens: 0,
    outputTokens: 0,
    provenance: 'unavailable',
  };
}
