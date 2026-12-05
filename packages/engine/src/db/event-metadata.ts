import type { Database } from 'bun:sqlite';
import { encode } from 'gpt-tokenizer';

const TEXT_ENCODING = { disallowedSpecial: new Set<string>() };

/** Claude/Anthropic BPE multiplier applied to token counts during event ingestion. */
export const CLAUDE_TOKEN_MULTIPLIER = 1.15;

/**
 * Payloads at or below this UTF-16 length are counted synchronously with `gpt-tokenizer`
 * (`is_estimated = 0`); larger payloads use an O(1) `~4 chars/token` heuristic (`is_estimated = 1`)
 * so event appends never block SQLite transactions on large tool outputs or blobs.
 */
export const EXACT_TOKENIZE_MAX_CHARS = 8_192;

/** Maximum payload size for automatic Plan-mode pinning (explicit `PLAN.md`/`SPEC.md`/`docs/*.md` edits still pin). */
export const MAX_AUTO_PIN_PAYLOAD_CHARS = 16_384;

export type EventPinKind = 'plan' | 'user';

export interface EventPinTag {
  readonly isPinned: 0 | 1;
  readonly pinKind: EventPinKind | null;
}

export interface EventTokenEstimate {
  readonly tokenCount: number;
  readonly isEstimated: boolean;
}

const PLAN_DOC_PATH_RE = /(?:^|[\\/])(?:PLAN\.md|SPEC\.md|docs[\\/][^"'\s`<>|]+\.md)$/i;
const PLAN_DOC_INLINE_RE =
  /(?:^|[\s"'`(:])((?:[A-Za-z0-9_.-]+[\\/])*(?:PLAN\.md|SPEC\.md|docs[\\/][A-Za-z0-9_./-]+\.md))\b/i;
const WRITE_TOOL_CUE_RE =
  /\b(?:fs_write|write_text_file|write_file|apply_patch|edit_file|create_file|patch|write)\b/i;
const PLAN_MODE_PINNABLE_KINDS = new Set([
  'turn.started',
  'text.range',
  'plan',
  'plan.update',
  'checklist.changed',
  'file_diff',
]);

const metadataColumnsCache = new WeakMap<Database, boolean>();

/**
 * Checks whether the opened database has migration v24's `event_log` metadata columns.
 * Caches true results per Database handle (migrations are append-only on an open DB).
 */
export function hasEventMetadataColumns(db: Database): boolean {
  if (metadataColumnsCache.get(db) === true) return true;
  try {
    const cols = db.query<{ name: string }, []>('PRAGMA table_info(event_log)').all();
    const has =
      cols.some((c) => c.name === 'is_pinned') && cols.some((c) => c.name === 'token_count');
    if (has) metadataColumnsCache.set(db, true);
    return has;
  } catch {
    return false;
  }
}

/** Returns true when `path` targets a durable planning artifact (`PLAN.md`, `SPEC.md`, `docs/*.md`). */
export function isPlanArtifactPath(rawPath: string): boolean {
  const normalized = rawPath.trim().replaceAll('\\', '/');
  if (!normalized) return false;
  return PLAN_DOC_PATH_RE.test(normalized);
}

/**
 * `tool.update` payloads may carry the full tool `output` (inline, or via `outputRef` when it
 * was stored as a text blob). That text is display-only: it is never replayed into model
 * context (handoff replay uses `summary`), so it must not inflate token counts or context
 * budgeting. Strip both fields before counting; everything else is counted unchanged.
 */
function stripToolOutputFields(payload: Record<string, unknown>): Record<string, unknown> {
  if (!('output' in payload) && !('outputRef' in payload)) return payload;
  const { output: _output, outputRef: _outputRef, ...rest } = payload;
  return rest;
}

/**
 * Computes event token count and whether it is a fast heuristic estimate (`isEstimated = true`
 * above `EXACT_TOKENIZE_MAX_CHARS`, `false` when counted via `gpt-tokenizer`), applying the
 * `1.15x` multiplier for Claude/Anthropic payloads. Top-level `output`/`outputRef` fields are
 * excluded (see {@link stripToolOutputFields}).
 */
export function estimateEventTokens(
  payloadOrJson: string | Record<string, unknown>,
  providerHint?: string | null,
): EventTokenEstimate {
  let counted: string | Record<string, unknown> = payloadOrJson;
  if (typeof payloadOrJson === 'string') {
    try {
      const parsed = JSON.parse(payloadOrJson) as unknown;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        counted = stripToolOutputFields(parsed as Record<string, unknown>);
      }
    } catch {
      // Not JSON: count the raw string unchanged.
    }
  } else {
    counted = stripToolOutputFields(payloadOrJson);
  }
  const text = typeof counted === 'string' ? counted : JSON.stringify(counted);
  if (!text) return { tokenCount: 0, isEstimated: false };

  const hint = (providerHint ?? '').toLowerCase();
  const isClaude =
    hint.includes('anthropic') ||
    hint.includes('claude') ||
    (typeof payloadOrJson === 'object' &&
      payloadOrJson !== null &&
      ((typeof payloadOrJson.providerId === 'string' &&
        payloadOrJson.providerId.toLowerCase().includes('anthropic')) ||
        (typeof payloadOrJson.modelId === 'string' &&
          payloadOrJson.modelId.toLowerCase().includes('claude')) ||
        (typeof payloadOrJson.harnessId === 'string' &&
          payloadOrJson.harnessId.toLowerCase() === 'claude-code')));

  const isEstimated = text.length > EXACT_TOKENIZE_MAX_CHARS;
  const base = isEstimated ? Math.ceil(text.length / 4) : encode(text, TEXT_ENCODING).length;
  const tokenCount = isClaude ? Math.ceil(base * CLAUDE_TOKEN_MULTIPLIER) : base;
  return { tokenCount, isEstimated };
}

/**
 * Computes event token count via `gpt-tokenizer` (or fast `~4 chars/token` estimate above
 * `EXACT_TOKENIZE_MAX_CHARS`) with a `1.15x` multiplier for Claude/Anthropic payloads.
 */
export function computeEventTokenCount(
  payloadOrJson: string | Record<string, unknown>,
  providerHint?: string | null,
): number {
  return estimateEventTokens(payloadOrJson, providerHint).tokenCount;
}

function collectCandidatePaths(payload: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ['path', 'filePath', 'file_path', 'target']) {
    const val = payload[key];
    if (typeof val === 'string' && val.trim()) out.push(val.trim());
  }
  if (Array.isArray(payload.paths)) {
    for (const entry of payload.paths) {
      if (typeof entry === 'string' && entry.trim()) out.push(entry.trim());
    }
  }
  for (const key of ['title', 'summary', 'description']) {
    const val = payload[key];
    if (typeof val === 'string') {
      const m = val.match(PLAN_DOC_INLINE_RE);
      if (m?.[1]) out.push(m[1]);
    }
  }
  return out;
}

function estimatePayloadChars(payload: Record<string, unknown>): number {
  let chars = 0;
  for (const val of Object.values(payload)) {
    if (typeof val === 'string') chars += val.length;
  }
  return chars;
}

/**
 * @primitive detectAutoPin
 * @invariants
 * - Auto-tags `is_pinned = 1, pin_kind = 'plan'` for:
 *   1. High-signal `Plan`-mode turns/decisions (`turn.started`, `text.range`, `plan`, `plan.update`,
 *      `checklist.changed`, `file_diff`) within `MAX_AUTO_PIN_PAYLOAD_CHARS` (never pinning noisy
 *      read-only tool outputs or unbounded blobs during Plan mode).
 *   2. File writes/patches targeting `PLAN.md`, `SPEC.md`, or `docs/*.md`.
 *   3. Checklist mutations (`checklist.changed`) and milestone roadmap updates (not every intermediate
 *      `subagent_update` heartbeat; live incomplete `task_progress_runs` are queried fresh into snapshots).
 * - Preserves explicit user pins (`isPinned === true` / `pinKind === 'user'`).
 * - Pure, deterministic, zero-I/O classification so both Stage 1 and Stage 2 compaction filter `WHERE is_pinned = 0`.
 * @consumers `SqliteEventJournal`, `AcpStore`, `TurnStore`, `BackgroundCompactor`
 */
export function detectAutoPin(input: {
  readonly kind: string;
  readonly presetId?: string | null;
  readonly payload?: Record<string, unknown> | null;
  readonly approvalMode?: string | null;
  readonly mode?: string | null;
}): EventPinTag {
  const payload = input.payload ?? {};
  const approvalMode =
    input.approvalMode ??
    (typeof payload.approvalMode === 'string' ? payload.approvalMode : undefined);
  const mode = input.mode ?? (typeof payload.mode === 'string' ? payload.mode : undefined);
  const presetId = (input.presetId ?? '').toLowerCase();

  // 1. Always pin explicit plan/checklist mutations regardless of mode.
  if (input.kind === 'plan' || input.kind === 'plan.update' || input.kind === 'checklist.changed') {
    return { isPinned: 1, pinKind: 'plan' };
  }

  // 2. Pin file writes/patches to PLAN.md, SPEC.md, or docs/*.md.
  if (
    input.kind === 'file_diff' ||
    input.kind === 'tool.call' ||
    input.kind === 'tool.update' ||
    input.kind === 'tool_call' ||
    input.kind === 'tool_result'
  ) {
    const toolName =
      (typeof payload.toolName === 'string' && payload.toolName) ||
      (typeof payload.toolKind === 'string' && payload.toolKind) ||
      (typeof payload.title === 'string' && payload.title) ||
      '';
    const isMutation =
      input.kind === 'file_diff' || payload.toolKind === 'edit' || WRITE_TOOL_CUE_RE.test(toolName);
    if (isMutation) {
      const paths = collectCandidatePaths(payload);
      if (paths.some(isPlanArtifactPath)) {
        return { isPinned: 1, pinKind: 'plan' };
      }
    }
  }

  // 3. Pin high-signal Plan-mode events (bounded by size, excluding noisy read-only tool outputs/thoughts).
  if (
    (approvalMode === 'plan' || mode === 'plan' || presetId === 'plan') &&
    PLAN_MODE_PINNABLE_KINDS.has(input.kind) &&
    estimatePayloadChars(payload) <= MAX_AUTO_PIN_PAYLOAD_CHARS
  ) {
    return { isPinned: 1, pinKind: 'plan' };
  }

  // 4. Pin only roadmap milestone subagent/task_progress events (live incomplete runs are queried fresh into snapshots).
  if (
    input.kind === 'subagent_update' ||
    input.kind === 'task_progress' ||
    input.kind === 'task_progress.update'
  ) {
    const isMilestone =
      payload.isRoadmapMilestone === true ||
      payload.status === 'completed' ||
      (typeof payload.currentStep === 'number' &&
        typeof payload.totalSteps === 'number' &&
        payload.currentStep >= payload.totalSteps);
    if (isMilestone && estimatePayloadChars(payload) <= MAX_AUTO_PIN_PAYLOAD_CHARS) {
      return { isPinned: 1, pinKind: 'plan' };
    }
  }

  // 5. Explicit pin flags on event payloads.
  if (payload.pinKind === 'plan') {
    return { isPinned: 1, pinKind: 'plan' };
  }
  if (payload.pinKind === 'user' || payload.isPinned === true || payload.pinned === true) {
    return { isPinned: 1, pinKind: 'user' };
  }

  return { isPinned: 0, pinKind: null };
}
