import type { Database } from 'bun:sqlite';
import { TokenCounter } from '../context/tokenizer';
import type { SemanticUiTool } from '../genui/catalog-compiler';

export const RECALL_THREAD_HISTORY_TOOL_NAME = 'recall_thread_history' as const;
export const RECALL_THREAD_HISTORY_MAX_TOKENS = 800;

/**
 * Frozen tool schema for `recall_thread_history`.
 * Omitted from fresh threads (0 schema tokens) and dynamically registered only after
 * `BackgroundCompactor` executes its first cut or `HandoffCompiler` performs a cross-harness switch.
 */
export const RECALL_THREAD_HISTORY_TOOL_SCHEMA: SemanticUiTool = Object.freeze({
  type: 'function' as const,
  function: Object.freeze({
    name: RECALL_THREAD_HISTORY_TOOL_NAME,
    description:
      'Recall pruned or earlier thread history from SQLite by full-text query or exact eventId (<=800 tokens).',
    parameters: Object.freeze({
      type: 'object' as const,
      properties: Object.freeze({
        query: Object.freeze({
          type: 'string',
          description: 'Full-text search query over earlier thread events.',
        }),
        eventId: Object.freeze({
          type: 'integer',
          description: 'Exact SQLite event sequence ID referenced by a pruned pointer stub.',
        }),
      }),
      additionalProperties: false,
    }),
  }),
});

export interface RecallThreadHistoryInput {
  readonly db: Database;
  readonly threadId: string;
  readonly query?: string;
  readonly eventId?: number;
  readonly maxTokens?: number;
  readonly tokenCounter?: TokenCounter;
}

export interface RecallHistoryHit {
  readonly eventId: number;
  readonly turnId: string | null;
  readonly kind: string;
  readonly createdAt: number;
  readonly excerpt: string;
}

export interface RecallThreadHistoryResult {
  readonly ok: boolean;
  readonly hits: readonly RecallHistoryHit[];
  readonly content: string;
  readonly tokens: number;
  readonly truncated: boolean;
  readonly elapsedMs: number;
}

interface RawRecallRow {
  seq: number;
  turn_id: string | null;
  kind: string;
  payload_json: string;
  created_at: number;
}

function hasEventLogFts(db: Database): boolean {
  try {
    const row = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'event_log_fts'",
      )
      .get();
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * Sanitizes free-text (including non-Latin Unicode scripts) into a safe FTS5 MATCH expression
 * by splitting on non-letter/non-number characters and quoting every term so operators (`OR`,
 * `NOT`, `NEAR`, column filters `col:term`, wildcards `*`) cannot inject FTS5 syntax.
 */
export function buildSafeFtsQuery(raw: string): string {
  const tokens = raw
    .trim()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 12);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replaceAll('"', '""')}"`).join(' OR ');
}

/** Escapes SQLite LIKE wildcards (`\`, `%`, `_`) so literal queries never match arbitrary rows. */
export function escapeLikePattern(raw: string): string {
  return raw.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

function summarizeEventPayload(kind: string, payloadJson: string): string {
  try {
    const parsed = JSON.parse(payloadJson) as Record<string, unknown>;
    if (typeof parsed.prompt === 'string') return parsed.prompt;
    if (typeof parsed.text === 'string') return parsed.text;
    if (typeof parsed.summary === 'string') {
      const title = typeof parsed.title === 'string' ? `${parsed.title}: ` : '';
      return `${title}${parsed.summary}`;
    }
    if (typeof parsed.title === 'string') return parsed.title;
    return `${kind} ${payloadJson}`;
  } catch {
    return payloadJson;
  }
}

function truncateToMaxTokens(text: string, maxTokens: number, counter: TokenCounter): string {
  if (counter.countTokens(text) <= maxTokens) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${text.slice(0, mid).trimEnd()}...`;
    if (counter.countTokens(candidate) <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${text.slice(0, lo).trimEnd()}...` : '';
}

/**
 * @primitive recallThreadHistory
 * @invariants
 * - Queries `bun:sqlite` `event_log` / `event_log_fts` scoped strictly to `threadId` in `<1 ms`.
 * - Caps returned payload strictly at `<= 800` `gpt-tokenizer` tokens (never blows out the active window).
 * - Supports full Unicode (including non-Latin scripts) in FTS5 and escapes `%`/`_`/`\` in LIKE fallback.
 * - Read-only query against the append-only journal; never mutates rows or leaks cross-thread events.
 * @consumers `RecallHistoryRegistry`, `DurableChatService`, `context-handoff.test.ts`
 */
export function recallThreadHistory(input: RecallThreadHistoryInput): RecallThreadHistoryResult {
  const started = performance.now();
  const counter = input.tokenCounter ?? new TokenCounter();
  const maxTokens = Math.min(
    RECALL_THREAD_HISTORY_MAX_TOKENS,
    Math.max(32, Math.floor(input.maxTokens ?? RECALL_THREAD_HISTORY_MAX_TOKENS)),
  );

  let rows: RawRecallRow[] = [];
  if (input.eventId !== undefined && Number.isSafeInteger(input.eventId) && input.eventId > 0) {
    const row = input.db
      .query<RawRecallRow, [string, number]>(
        `SELECT seq, turn_id, kind, payload_json, created_at
         FROM event_log
         WHERE thread_id = ?1 AND seq = ?2
         LIMIT 1`,
      )
      .get(input.threadId, input.eventId);
    if (row) rows = [row];
  } else if (input.query && input.query.trim().length > 0) {
    const trimmedQuery = input.query.trim();
    const ftsQuery = buildSafeFtsQuery(trimmedQuery);
    if (hasEventLogFts(input.db)) {
      if (ftsQuery) {
        try {
          rows = input.db
            .query<RawRecallRow, [string, string]>(
              `SELECT e.seq, e.turn_id, e.kind, e.payload_json, e.created_at
               FROM event_log_fts f
               JOIN event_log e ON e.seq = f.rowid
               WHERE event_log_fts MATCH ?1 AND e.thread_id = ?2
               ORDER BY bm25(event_log_fts), e.seq DESC
               LIMIT 12`,
            )
            .all(ftsQuery, input.threadId);
        } catch {
          rows = [];
        }
      }
    } else {
      const escaped = escapeLikePattern(trimmedQuery.slice(0, 128));
      const likeTerm = `%${escaped}%`;
      rows = input.db
        .query<RawRecallRow, [string, string]>(
          `SELECT seq, turn_id, kind, payload_json, created_at
           FROM event_log
           WHERE thread_id = ?1 AND payload_json LIKE ?2 ESCAPE '\\'
           ORDER BY seq DESC
           LIMIT 12`,
        )
        .all(input.threadId, likeTerm);
    }
  } else {
    rows = input.db
      .query<RawRecallRow, [string]>(
        `SELECT seq, turn_id, kind, payload_json, created_at
         FROM event_log
         WHERE thread_id = ?1
         ORDER BY seq DESC
         LIMIT 8`,
      )
      .all(input.threadId);
  }

  const hits: RecallHistoryHit[] = [];
  const lines: string[] = [];
  let usedTokens = 0;
  let truncated = false;

  for (const row of rows) {
    const rawExcerpt = summarizeEventPayload(row.kind, row.payload_json);
    const prefix = `[event_id=${row.seq} kind=${row.kind}${row.turn_id ? ` turn=${row.turn_id}` : ''}] `;
    const fullLine = `${prefix}${rawExcerpt}`;
    const lineTokens = counter.countTokens(fullLine);

    if (usedTokens + lineTokens <= maxTokens) {
      lines.push(fullLine);
      usedTokens += lineTokens;
      hits.push({
        eventId: row.seq,
        turnId: row.turn_id,
        kind: row.kind,
        createdAt: row.created_at,
        excerpt: rawExcerpt,
      });
      continue;
    }

    const remaining = maxTokens - usedTokens;
    if (remaining > 16) {
      const clipped = truncateToMaxTokens(fullLine, remaining, counter);
      if (clipped) {
        lines.push(clipped);
        usedTokens = counter.countTokens(lines.join('\n'));
        hits.push({
          eventId: row.seq,
          turnId: row.turn_id,
          kind: row.kind,
          createdAt: row.created_at,
          excerpt: clipped.slice(prefix.length),
        });
      }
    }
    truncated = true;
    break;
  }

  let content = lines.join('\n');
  let tokens = counter.countTokens(content);
  if (tokens > maxTokens) {
    content = truncateToMaxTokens(content, maxTokens, counter);
    tokens = counter.countTokens(content);
    truncated = true;
  }

  return {
    ok: true,
    hits,
    content,
    tokens,
    truncated,
    elapsedMs: performance.now() - started,
  };
}

/**
 * @primitive RecallHistoryRegistry
 * @invariants
 * - Omits `recall_thread_history` from static tool arrays on fresh threads (0 schema tokens).
 * - Activates `recall_thread_history` for a `threadId` strictly after `BackgroundCompactor`'s first cut
 *   or `HandoffCompiler`'s first cross-harness switch.
 * - Produces deterministically sorted tool arrays so prompt-cache prefix byte order stays stable.
 * @consumers `DurableChatService`, `BackgroundCompactor`, `HandoffCompiler`, `context-handoff.test.ts`
 */
export class RecallHistoryRegistry {
  private readonly activatedThreads = new Map<string, 'compaction' | 'handoff'>();

  markCompacted(threadId: string): void {
    if (!this.activatedThreads.has(threadId)) {
      this.activatedThreads.set(threadId, 'compaction');
    }
  }

  markCrossHarnessSwitch(threadId: string): void {
    if (!this.activatedThreads.has(threadId)) {
      this.activatedThreads.set(threadId, 'handoff');
    }
  }

  isRegistered(threadId: string): boolean {
    return this.activatedThreads.has(threadId);
  }

  activationReason(threadId: string): 'compaction' | 'handoff' | null {
    return this.activatedThreads.get(threadId) ?? null;
  }

  clearThread(threadId: string): void {
    this.activatedThreads.delete(threadId);
  }

  /**
   * Returns `baseTools` unchanged on fresh threads; appends `RECALL_THREAD_HISTORY_TOOL_SCHEMA`
   * (deterministically sorted by function name) once activated for `threadId`.
   */
  getToolSchemasForThread(
    threadId: string,
    baseTools: readonly SemanticUiTool[] = [],
  ): readonly SemanticUiTool[] {
    if (!this.isRegistered(threadId)) {
      return baseTools;
    }
    if (baseTools.some((t) => t.function.name === RECALL_THREAD_HISTORY_TOOL_NAME)) {
      return baseTools;
    }
    return Object.freeze(
      [...baseTools, RECALL_THREAD_HISTORY_TOOL_SCHEMA].sort((a, b) =>
        a.function.name < b.function.name ? -1 : a.function.name === b.function.name ? 0 : 1,
      ),
    );
  }
}
