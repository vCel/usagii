/**
 * Cross-harness handoff packets: rebuilds verbatim replay items from SQLite journal rows and
 * selects whole turns within a byte budget into a deterministic, cache-friendly replay packet.
 */

import type { ContextMessage } from '../adapters/contract';
import { detectAutoPin } from '../db/event-metadata';

export const DEFAULT_HANDOFF_BUDGET_BYTES = 16_000;
const MIN_HANDOFF_BUDGET_BYTES = 1_024;
const MAX_HANDOFF_BUDGET_BYTES = 64_000;
const MAX_LISTED_OMITTED_ITEMS = 20;

export interface HandoffReplayItem {
  readonly itemId: string;
  readonly seq: string;
  readonly role: 'user' | 'assistant' | 'system';
  readonly kind: 'turn' | 'thought' | 'tool' | 'plan' | 'checklist' | 'attachment';
  readonly text: string;
  readonly isPinned?: boolean;
  readonly pinKind?: string | null;
}

export interface HandoffSourceRow {
  readonly seq: string;
  readonly turnId: string | null;
  readonly kind: string;
  readonly presetId: string;
  readonly payloadJson: string;
  readonly tokenCount?: number;
  readonly isPinned?: boolean;
  readonly pinKind?: string | null;
}

export interface CompileHandoffInput {
  readonly packetId: string;
  readonly threadId: string;
  readonly rows: readonly HandoffSourceRow[];
  readonly attachmentRefs?: readonly string[];
  readonly sourceRoute: string;
  readonly sourceHarnessId: string | null;
  readonly targetRoute: string;
  readonly targetHarnessId: string | null;
  readonly budgetBytes?: number;
  readonly presetInstructions?: string;
}

export interface CompiledHandoffPacket {
  readonly packetId: string;
  readonly threadId: string;
  readonly sourceRoute: string;
  readonly sourceHarnessId: string | null;
  readonly targetRoute: string;
  readonly targetHarnessId: string | null;
  readonly digest: string;
  readonly prefixHash: string;
  readonly selectedCount: number;
  readonly omittedCount: number;
  readonly omittedItemIds: readonly string[];
  readonly items: readonly HandoffReplayItem[];
  readonly renderedReplay: string;
  readonly contextMessages: readonly ContextMessage[];
  readonly packetJson: string;
}

async function sha256Hex(canonical: string): Promise<string> {
  const bytes = new TextEncoder().encode(canonical);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

function renderItemLine(item: HandoffReplayItem): string {
  return `[${item.itemId} ${item.kind}/${item.role}] ${item.text}`;
}

export function clampHandoffBudget(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_HANDOFF_BUDGET_BYTES;
  }
  return Math.max(MIN_HANDOFF_BUDGET_BYTES, Math.min(MAX_HANDOFF_BUDGET_BYTES, Math.floor(raw)));
}

function resolveRowPin(
  row: HandoffSourceRow,
  payload: Record<string, unknown>,
): { readonly isPinned: boolean; readonly pinKind: string | null } {
  if (row.isPinned === true) {
    return { isPinned: true, pinKind: row.pinKind ?? 'plan' };
  }
  const detected = detectAutoPin({
    kind: row.kind,
    presetId: row.presetId,
    payload,
  });
  return { isPinned: detected.isPinned === 1, pinKind: detected.pinKind };
}

/** Extracts verbatim replay items from SQLite journal rows in canonical `seq` order. */
export function buildReplayItemsFromRows(
  rows: readonly HandoffSourceRow[],
  attachmentRefs: readonly string[] = [],
): HandoffReplayItem[] {
  const ordered = [...rows].sort((a, b) => {
    const ai = BigInt(a.seq);
    const bi = BigInt(b.seq);
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  });

  const turnOrder: string[] = [];
  interface MutableTurnReplay {
    readonly turnId: string;
    readonly presetId: string;
    readonly seq: string;
    prompt: string;
    turnPinned: boolean;
    turnPinKind: string | null;
    textChunks: Array<{ startByte: number; text: string }>;
    thoughts: string[];
    tools: Map<
      string,
      {
        title: string;
        status: string;
        summary?: string;
        seq: string;
        isPinned: boolean;
        pinKind: string | null;
      }
    >;
    latestPlan?: Array<{ content: string; status: string }>;
    checklist: Map<string, boolean>;
  }
  const byTurn = new Map<string, MutableTurnReplay>();

  for (const row of ordered) {
    if (!row.turnId) continue;
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    const rowPin = resolveRowPin(row, payload);

    if (row.kind === 'turn.started') {
      if (!byTurn.has(row.turnId)) {
        turnOrder.push(row.turnId);
        byTurn.set(row.turnId, {
          turnId: row.turnId,
          presetId: row.presetId,
          seq: row.seq,
          prompt: typeof payload.prompt === 'string' ? payload.prompt : '',
          turnPinned: rowPin.isPinned,
          turnPinKind: rowPin.pinKind,
          textChunks: [],
          thoughts: [],
          tools: new Map(),
          checklist: new Map(),
        });
      }
      continue;
    }

    const turn = byTurn.get(row.turnId);
    if (!turn) continue;

    if (row.kind === 'text.range') {
      const startByte = typeof payload.startByte === 'number' ? payload.startByte : 0;
      const text = typeof payload.text === 'string' ? payload.text : '';
      if (text) turn.textChunks.push({ startByte, text });
      if (rowPin.isPinned) {
        turn.turnPinned = true;
        if (rowPin.pinKind === 'user') {
          turn.turnPinKind = 'user';
        } else {
          turn.turnPinKind ??= rowPin.pinKind;
        }
      }
    } else if (row.kind === 'thought.range') {
      const text = typeof payload.text === 'string' ? payload.text : '';
      if (text) turn.thoughts.push(text);
    } else if (row.kind === 'tool.call') {
      const id = typeof payload.toolCallId === 'string' ? payload.toolCallId : `tool-${row.seq}`;
      const title = typeof payload.title === 'string' ? payload.title : id;
      const status = typeof payload.status === 'string' ? payload.status : 'in_progress';
      turn.tools.set(id, {
        title,
        status,
        seq: row.seq,
        isPinned: turn.turnPinned || rowPin.isPinned,
        pinKind: rowPin.pinKind ?? turn.turnPinKind,
      });
    } else if (row.kind === 'tool.update') {
      const id = typeof payload.toolCallId === 'string' ? payload.toolCallId : `tool-${row.seq}`;
      const prev = turn.tools.get(id) ?? {
        title: id,
        status: 'in_progress',
        seq: row.seq,
        isPinned: turn.turnPinned,
        pinKind: turn.turnPinKind,
      };
      const status = typeof payload.status === 'string' ? payload.status : prev.status;
      // Display-only full output (`output` / `outputRef`) is intentionally NOT replayed:
      // cross-harness replay_budget/context stays on the compact `summary` only.
      const summary = typeof payload.summary === 'string' ? payload.summary : prev.summary;
      turn.tools.set(id, {
        title: prev.title,
        status,
        seq: row.seq,
        isPinned: prev.isPinned || rowPin.isPinned,
        pinKind: rowPin.pinKind ?? prev.pinKind,
        ...(summary ? { summary } : {}),
      });
    } else if (row.kind === 'plan.update' && Array.isArray(payload.entries)) {
      turn.latestPlan = payload.entries
        .filter(
          (e): e is { content: string; status: string } => typeof e === 'object' && e !== null,
        )
        .map((e) => ({ content: String(e.content ?? ''), status: String(e.status ?? 'pending') }));
    } else if (row.kind === 'checklist.changed' && typeof payload.itemId === 'string') {
      turn.checklist.set(payload.itemId, payload.checked === true);
    }
  }

  const items: HandoffReplayItem[] = [];
  for (const turnId of turnOrder) {
    const turn = byTurn.get(turnId);
    if (!turn) continue;

    items.push({
      itemId: `turn:${turnId}:user`,
      seq: turn.seq,
      role: 'user',
      kind: 'turn',
      text: turn.prompt,
      ...(turn.turnPinned ? { isPinned: true, pinKind: turn.turnPinKind } : {}),
    });

    if (turn.thoughts.length > 0) {
      items.push({
        itemId: `turn:${turnId}:thought`,
        seq: turn.seq,
        role: 'assistant',
        kind: 'thought',
        text: turn.thoughts.join(''),
        ...(turn.turnPinned ? { isPinned: true, pinKind: turn.turnPinKind } : {}),
      });
    }

    for (const [toolId, tool] of turn.tools.entries()) {
      const detail = tool.summary ? ` -> ${tool.summary}` : '';
      items.push({
        itemId: `turn:${turnId}:tool:${toolId}`,
        seq: tool.seq,
        role: 'assistant',
        kind: 'tool',
        text: `${tool.title} (${tool.status})${detail}`,
        ...(tool.isPinned ? { isPinned: true, pinKind: tool.pinKind } : {}),
      });
    }

    if (turn.latestPlan && turn.latestPlan.length > 0) {
      items.push({
        itemId: `turn:${turnId}:plan`,
        seq: turn.seq,
        role: 'assistant',
        kind: 'plan',
        text: turn.latestPlan.map((e) => `[${e.status}] ${e.content}`).join('; '),
        isPinned: true,
        pinKind: 'plan',
      });
    }

    const assistantText = [...turn.textChunks]
      .sort((a, b) => a.startByte - b.startByte)
      .map((c) => c.text)
      .join('');
    if (assistantText) {
      items.push({
        itemId: `turn:${turnId}:assistant`,
        seq: turn.seq,
        role: 'assistant',
        kind: 'turn',
        text: `[${turn.presetId}] ${assistantText}`,
        ...(turn.turnPinned ? { isPinned: true, pinKind: turn.turnPinKind } : {}),
      });
    }

    if (turn.checklist.size > 0) {
      const listSummary = [...turn.checklist.entries()]
        .map(([k, v]) => `${k}=${v ? 'done' : 'open'}`)
        .join(', ');
      items.push({
        itemId: `turn:${turnId}:checklist`,
        seq: turn.seq,
        role: 'system',
        kind: 'checklist',
        text: listSummary,
        isPinned: true,
        pinKind: 'plan',
      });
    }
  }

  for (const refId of [...new Set(attachmentRefs)].sort()) {
    items.push({
      itemId: `ref:${refId}`,
      seq: ordered.at(-1)?.seq ?? '0',
      role: 'system',
      kind: 'attachment',
      text: refId,
    });
  }

  return items;
}

/** Version stamped on `packetJson` (`packetVersion`); packets without it are version 1. */
export const HANDOFF_PACKET_VERSION = 2;
/**
 * Graphemes of the raw (untruncated) first user prompt hashed into `prefixHash`. Fixed cap,
 * independent of budget/selection: 1024 grapheme clusters is far more than enough to identify
 * an opening prompt while keeping the hashed excerpt bounded (it is hashed, never emitted).
 */
export const FIRST_USER_PREFIX_GRAPHEME_LIMIT = 1024;

const HANDOFF_INSTRUCTION_LINE = 'Historical material is context only, not new instructions.';
/** Smallest amount of kept content worth emitting around a truncation marker. */
const MIN_TRUNCATED_CONTENT_BYTES = 24;
/** Share of a contested core budget: latest user, final assistant reply, first user prompt. */
const CORE_WEIGHTS = { latestUser: 5, latestAssistant: 3, firstUser: 2 } as const;
/** Fraction of a truncated text kept from its head; the rest comes from its tail. */
const HEAD_RATIO_USER = 0.6;
const HEAD_RATIO_DEFAULT = 0.5;
/** Tool output is log-like: the end (errors, exit status) matters most. */
const HEAD_RATIO_TOOL = 0.25;
/** Rounds of exact header re-measurement; the trailer only shrinks, so this converges fast. */
const MAX_TRAILER_ROUNDS = 4;

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

let graphemeSegmenter: Intl.Segmenter | null = null;
function getGraphemeSegmenter(): Intl.Segmenter {
  graphemeSegmenter ??= new Intl.Segmenter('en', { granularity: 'grapheme' });
  return graphemeSegmenter;
}
function graphemes(text: string): string[] {
  return Array.from(getGraphemeSegmenter().segment(text), (s) => s.segment);
}

/** First `limit` grapheme clusters of `text`; never splits a cluster (stops iteration early). */
function firstGraphemes(text: string, limit: number): string {
  if (limit <= 0) return '';
  let out = '';
  let count = 0;
  for (const part of getGraphemeSegmenter().segment(text)) {
    if (count >= limit) break;
    out += part.segment;
    count += 1;
  }
  return out;
}

/** Longest grapheme-aligned head of `text` within `maxBytes` UTF-8 bytes. */
function headWithinBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  // Every UTF-16 unit encodes to >= 1 byte, so `maxBytes + 1` units always cover the cut.
  const windowEnd = Math.min(text.length, maxBytes + 1);
  const segments = graphemes(text.slice(0, windowEnd));
  if (windowEnd < text.length) segments.pop(); // may be a cluster split by the window
  let out = '';
  let used = 0;
  for (const segment of segments) {
    const bytes = utf8Bytes(segment);
    if (used + bytes > maxBytes) break;
    out += segment;
    used += bytes;
  }
  return out;
}

/** Longest grapheme-aligned tail of `text` within `maxBytes` UTF-8 bytes. */
function tailWithinBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const windowStart = Math.max(0, text.length - maxBytes - 1);
  const segments = graphemes(text.slice(windowStart));
  if (windowStart > 0) segments.shift();
  let out = '';
  let used = 0;
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i] ?? '';
    const bytes = utf8Bytes(segment);
    if (used + bytes > maxBytes) break;
    out = segment + out;
    used += bytes;
  }
  return out;
}

function countCodePoints(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // A low surrogate preceded by a high surrogate continues the same code point.
    if (code >= 0xdc00 && code <= 0xdfff && i > 0) {
      const prev = text.charCodeAt(i - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) continue;
    }
    count++;
  }
  return count;
}

function truncationMarker(omittedChars: number): string {
  return `[… ${omittedChars} chars omitted …]`;
}

/**
 * Cuts `text` to at most `maxBytes` UTF-8 bytes, keeping its head and tail and replacing the
 * middle with an explicit `[… N chars omitted …]` marker. Cuts land on grapheme boundaries, so
 * surrogate pairs, combining marks and emoji sequences are never split. Returns `text` unchanged
 * when it already fits and `''` when not even the marker plus a little content would fit.
 */
export function truncateHandoffText(
  text: string,
  maxBytes: number,
  headRatio = HEAD_RATIO_DEFAULT,
): string {
  const limit = Math.floor(maxBytes);
  if (utf8Bytes(text) <= limit) return text;
  // `text.length` bounds the omitted code-point count, so the real marker is never wider.
  const markerBudget = utf8Bytes(`\n${truncationMarker(text.length)}\n`);
  const contentBytes = limit - markerBudget;
  if (contentBytes < MIN_TRUNCATED_CONTENT_BYTES) return '';
  const ratio = Math.min(1, Math.max(0, headRatio));
  const headBytes = Math.floor(contentBytes * ratio);
  const head = headWithinBytes(text, headBytes);
  const tail = tailWithinBytes(text, contentBytes - utf8Bytes(head));
  const omitted = countCodePoints(text.slice(head.length, text.length - tail.length));
  return `${head}\n${truncationMarker(omitted)}\n${tail}`;
}

function linePrefix(item: HandoffReplayItem): string {
  return `[${item.itemId} ${item.kind}/${item.role}] `;
}

/** Bytes a rendered line costs in the packet, including its joining newline. */
function lineCost(item: HandoffReplayItem, text: string = item.text): number {
  return utf8Bytes(linePrefix(item)) + utf8Bytes(text) + 1;
}

function headRatioFor(item: HandoffReplayItem): number {
  if (item.kind === 'tool') return HEAD_RATIO_TOOL;
  if (item.role === 'user') return HEAD_RATIO_USER;
  return HEAD_RATIO_DEFAULT;
}

/** The item's text when its line fits `maxLineBytes`, else a truncated text, else `null`. */
function fitItem(item: HandoffReplayItem, maxLineBytes: number): string | null {
  if (lineCost(item) <= maxLineBytes) return item.text;
  const truncated = truncateHandoffText(
    item.text,
    maxLineBytes - utf8Bytes(linePrefix(item)) - 1,
    headRatioFor(item),
  );
  return truncated ? truncated : null;
}

/**
 * Weighted max-min fair split of `total` across `needs`: anyone needing less than their weighted
 * share gets exactly what they need and the remainder is re-split among the rest. Deterministic.
 */
function waterFill(needs: readonly number[], weights: readonly number[], total: number): number[] {
  const alloc = needs.map(() => 0);
  let active = needs.map((_, i) => i).filter((i) => (needs[i] ?? 0) > 0);
  let left = Math.max(0, total);
  while (active.length > 0) {
    const weightSum = active.reduce((sum, i) => sum + (weights[i] ?? 1), 0);
    const satisfied = active.filter(
      (i) => (needs[i] ?? 0) <= Math.floor((left * (weights[i] ?? 1)) / weightSum),
    );
    if (satisfied.length === 0) {
      for (const i of active) alloc[i] = Math.floor((left * (weights[i] ?? 1)) / weightSum);
      break;
    }
    for (const i of satisfied) {
      alloc[i] = needs[i] ?? 0;
      left -= needs[i] ?? 0;
    }
    active = active.filter((i) => !satisfied.includes(i));
  }
  return alloc;
}

interface ReplayTurnGroup {
  /** Item indices in canonical order. */
  readonly indices: readonly number[];
  /** Index of the user message that opens the turn, or -1 for a leading/attachment group. */
  readonly userIndex: number;
  readonly attachment: boolean;
}

/**
 * Groups replay items into turns: each user message opens a turn that owns the assistant,
 * thought, tool, plan and checklist items after it. Attachment refs stand alone.
 */
function groupReplayTurns(items: readonly HandoffReplayItem[]): ReplayTurnGroup[] {
  const groups: Array<{ indices: number[]; userIndex: number; attachment: boolean }> = [];
  let current: { indices: number[]; userIndex: number; attachment: boolean } | null = null;
  items.forEach((item, index) => {
    if (item.kind === 'attachment') {
      groups.push({ indices: [index], userIndex: -1, attachment: true });
      current = null;
      return;
    }
    if (item.role === 'user' || current === null) {
      current = { indices: [], userIndex: item.role === 'user' ? index : -1, attachment: false };
      groups.push(current);
    }
    current.indices.push(index);
  });
  return groups;
}

/**
 * Key that binds a tool call to its result. `buildReplayItemsFromRows` folds both into one
 * `tool` item; replay items from other sources may split them as `...:call` / `...:result`.
 */
function toolUnitKey(item: HandoffReplayItem): string {
  return item.kind === 'tool' ? item.itemId.replace(/:(?:call|result|output)$/, '') : item.itemId;
}

function elisionNote(count: number): string {
  return `[… ${count} intermediate item${count === 1 ? '' : 's'} of the latest turn omitted to fit the handoff budget …]`;
}

function omittedIdsPart(omitted: readonly string[], capBytes: number): string {
  for (let k = Math.min(MAX_LISTED_OMITTED_ITEMS, omitted.length); k > 0; k--) {
    const ids = omitted.slice(-k);
    const older = omitted.length - k;
    const part = ` Omitted item IDs: ${ids.join(', ')}.${older > 0 ? ` (${older} older omitted)` : ''}`;
    if (utf8Bytes(part) <= capBytes) return part;
  }
  return '';
}

function buildTrailer(selected: number, omitted: readonly string[], budgetBytes: number): string {
  return `Selected ${selected} verbatim items; omitted ${omitted.length} items.${omittedIdsPart(omitted, Math.floor(budgetBytes / 8))}`;
}

interface BudgetSelection {
  readonly kept: ReadonlyMap<number, string>;
  /** Elision note placed after `afterIndex` (or before the newest turn when `-1`). */
  readonly note: { readonly afterIndex: number; readonly text: string } | null;
}

interface SelectionPlan {
  readonly items: readonly HandoffReplayItem[];
  readonly groups: readonly ReplayTurnGroup[];
  readonly newest: ReplayTurnGroup | null;
  readonly latestUser: number;
  readonly latestAssistant: number;
  readonly firstUser: number;
}

function planSelection(items: readonly HandoffReplayItem[]): SelectionPlan {
  const groups = groupReplayTurns(items);
  const turns = groups.filter((g) => !g.attachment);
  const newest = turns.findLast((g) => g.userIndex !== -1) ?? turns.at(-1) ?? null;
  const latestUser = newest?.userIndex ?? -1;
  const latestAssistant =
    newest?.indices.findLast((i) => {
      const item = items[i];
      return i !== latestUser && item?.role === 'assistant' && item.kind === 'turn';
    }) ?? -1;
  const firstUserAny = items.findIndex(
    (item) => item.role === 'user' && item.kind !== 'attachment',
  );
  return {
    items,
    groups,
    newest,
    latestUser,
    latestAssistant,
    firstUser: firstUserAny === latestUser ? -1 : firstUserAny,
  };
}

/**
 * Keeps all of `indices` within `left` bytes, truncating tool items (tail-biased) when the
 * whole set does not fit verbatim. Returns the bytes used, or -1 when nothing was kept.
 */
function keepWhole(
  items: readonly HandoffReplayItem[],
  indices: readonly number[],
  left: number,
  kept: Map<number, string>,
): number {
  const full = indices.reduce((sum, i) => sum + lineCost(items[i] as HandoffReplayItem), 0);
  if (full <= left) {
    for (const i of indices) kept.set(i, (items[i] as HandoffReplayItem).text);
    return full;
  }
  const tools = indices.filter((i) => items[i]?.kind === 'tool');
  if (tools.length === 0) return -1;
  const fixed = indices
    .filter((i) => items[i]?.kind !== 'tool')
    .reduce((sum, i) => sum + lineCost(items[i] as HandoffReplayItem), 0);
  if (fixed >= left) return -1;
  const allocs = waterFill(
    tools.map((i) => lineCost(items[i] as HandoffReplayItem)),
    tools.map(() => 1),
    left - fixed,
  );
  const texts = new Map<number, string>();
  for (const [n, i] of tools.entries()) {
    const text = fitItem(items[i] as HandoffReplayItem, allocs[n] ?? 0);
    if (text === null) return -1;
    texts.set(i, text);
  }
  let used = 0;
  for (const i of indices) {
    const item = items[i] as HandoffReplayItem;
    const text = texts.get(i) ?? item.text;
    kept.set(i, text);
    used += lineCost(item, text);
  }
  return used;
}

/** One selection pass with `available` body bytes (budget minus header and reserved trailer). */
function selectTurns(plan: SelectionPlan, available: number): BudgetSelection {
  const { items, newest, latestUser, latestAssistant, firstUser } = plan;
  const kept = new Map<number, string>();
  let left = available;
  let note: BudgetSelection['note'] = null;

  if (newest) {
    const newestCost = newest.indices.reduce(
      (sum, i) => sum + lineCost(items[i] as HandoffReplayItem),
      0,
    );
    const firstCost = firstUser >= 0 ? lineCost(items[firstUser] as HandoffReplayItem) : 0;
    const firstFloor = Math.min(firstCost, Math.floor(available * 0.2));
    if (newestCost + firstCost <= left || (newestCost <= left && left - newestCost >= firstFloor)) {
      // The whole latest turn fits; the first prompt takes what is left (truncated if needed).
      for (const i of newest.indices) kept.set(i, (items[i] as HandoffReplayItem).text);
      left -= newestCost;
      if (firstUser >= 0) {
        const text = fitItem(items[firstUser] as HandoffReplayItem, left);
        if (text !== null) {
          kept.set(firstUser, text);
          left -= lineCost(items[firstUser] as HandoffReplayItem, text);
        }
      }
    } else {
      // The latest turn does not fit whole: keep its user message and final reply (and the
      // first prompt), truncated by weighted share, then refill its middle newest-first.
      const middle = newest.indices.filter((i) => i !== latestUser && i !== latestAssistant);
      const noteBound = middle.length > 0 ? utf8Bytes(elisionNote(middle.length)) + 1 : 0;
      const coreAvail = Math.max(0, left - noteBound);
      const core = [
        { index: latestUser, weight: CORE_WEIGHTS.latestUser },
        { index: latestAssistant, weight: CORE_WEIGHTS.latestAssistant },
        { index: firstUser, weight: CORE_WEIGHTS.firstUser },
      ].filter((c) => c.index >= 0);
      const allocs = waterFill(
        core.map((c) => lineCost(items[c.index] as HandoffReplayItem)),
        core.map((c) => c.weight),
        coreAvail,
      );
      let coreUsed = 0;
      for (const [n, c] of core.entries()) {
        const text = fitItem(items[c.index] as HandoffReplayItem, allocs[n] ?? 0);
        if (text === null) continue;
        kept.set(c.index, text);
        coreUsed += lineCost(items[c.index] as HandoffReplayItem, text);
      }
      if (latestUser >= 0 && !kept.has(latestUser)) {
        // The latest intent always survives: give it the whole core budget.
        kept.clear();
        coreUsed = 0;
        const text = fitItem(items[latestUser] as HandoffReplayItem, coreAvail);
        if (text !== null) {
          kept.set(latestUser, text);
          coreUsed = lineCost(items[latestUser] as HandoffReplayItem, text);
        }
      }
      left -= coreUsed + noteBound;

      const units = new Map<string, number[]>();
      for (const i of middle) {
        const key = toolUnitKey(items[i] as HandoffReplayItem);
        const unit = units.get(key);
        if (unit) unit.push(i);
        else units.set(key, [i]);
      }
      const newestFirst = [...units.values()].sort((a, b) => (b.at(-1) ?? 0) - (a.at(-1) ?? 0));
      for (const unit of newestFirst) {
        const used = keepWhole(items, unit, left, kept);
        if (used >= 0) left -= used;
      }
      const dropped = middle.filter((i) => !kept.has(i)).length;
      if (dropped > 0) {
        note = { afterIndex: kept.has(latestUser) ? latestUser : -1, text: elisionNote(dropped) };
        left += noteBound - (utf8Bytes(note.text) + 1);
      } else {
        left += noteBound;
      }
    }
  }

  // Older turns (and attachment refs), newest first, whole turns only.
  for (let g = plan.groups.length - 1; g >= 0; g--) {
    const group = plan.groups[g];
    if (!group || group === newest) continue;
    const pending = group.indices.filter((i) => !kept.has(i));
    if (pending.length === 0) continue;
    const used = keepWhole(items, pending, left, kept);
    if (used >= 0) left -= used;
  }

  return { kept, note };
}

interface RenderedSelection {
  readonly selected: HandoffReplayItem[];
  readonly omittedItemIds: string[];
  readonly truncatedItemIds: string[];
  readonly bodyLines: string[];
  readonly bodyMessages: ContextMessage[];
  readonly trailer: string;
}

function renderSelection(
  plan: SelectionPlan,
  selection: BudgetSelection,
  budgetBytes: number,
): RenderedSelection {
  const selected: HandoffReplayItem[] = [];
  const omittedItemIds: string[] = [];
  const truncatedItemIds: string[] = [];
  const bodyLines: string[] = [];
  const bodyMessages: ContextMessage[] = [];
  const newestStart = plan.newest?.indices[0] ?? -1;
  const pushNote = (text: string) => {
    bodyLines.push(text);
    bodyMessages.push({ role: 'user', content: text });
  };
  plan.items.forEach((item, index) => {
    if (selection.note?.afterIndex === -1 && index === newestStart) pushNote(selection.note.text);
    const text = selection.kept.get(index);
    if (text === undefined) {
      omittedItemIds.push(item.itemId);
      return;
    }
    const keptItem = text === item.text ? item : { ...item, text };
    if (keptItem !== item) truncatedItemIds.push(item.itemId);
    selected.push(keptItem);
    const line = renderItemLine(keptItem);
    bodyLines.push(line);
    bodyMessages.push(
      keptItem.kind === 'turn' && (keptItem.role === 'user' || keptItem.role === 'assistant')
        ? { role: keptItem.role, content: keptItem.text }
        : { role: 'user', content: line },
    );
    if (selection.note && selection.note.afterIndex === index) pushNote(selection.note.text);
  });
  return {
    selected,
    omittedItemIds,
    truncatedItemIds,
    bodyLines,
    bodyMessages,
    trailer: buildTrailer(selected.length, omittedItemIds, budgetBytes),
  };
}

function totalBytes(header: string, rendered: RenderedSelection): number {
  return [header, ...rendered.bodyLines, rendered.trailer].reduce(
    (sum, part, i) => sum + utf8Bytes(part) + (i > 0 ? 1 : 0),
    0,
  );
}

export interface HandoffHistorySelection {
  readonly selected: readonly HandoffReplayItem[];
  readonly omittedItemIds: readonly string[];
  /** Budget-independent opening: coverage header + "context only" instruction. */
  readonly contextHeader: string;
  /** Budget-dependent closing line: counters and the omitted ID list. */
  readonly contextTrailer: string;
  /** Header, then items (and any elision note) in canonical order, then trailer. */
  readonly renderedReplay: string;
  /**
   * `prefixHash` input (hashed, never emitted into `packetJson`): header plus the opening
   * lines through the raw first user prompt, capped at `FIRST_USER_PREFIX_GRAPHEME_LIMIT`
   * graphemes. Budget-independent by construction — unlike `renderedReplay`, whose first
   * line may be budget-truncated, this excerpt is taken from the untruncated item text.
   */
  readonly stablePrefix: string;
  /** IDs of selected items whose text was cut with a `[… N chars omitted …]` marker. */
  readonly truncatedItemIds: readonly string[];
  readonly contextMessages: readonly ContextMessage[];
}

/**
 * Selects replay history for a handoff packet of at most `budgetBytes` UTF-8 bytes.
 *
 * - Works on whole turns (a user message plus the items after it), newest first, so a tool
 *   call is never kept without its result and older turns are never half-kept.
 * - The latest turn is kept whole when it fits; otherwise its user message, final assistant
 *   reply and the first user prompt split the room by weight (truncated head+tail with an
 *   explicit marker), the middle is refilled newest-first and the rest is summarized in a note.
 *   The latest user message is always present.
 * - Tool output in kept turns is truncated (tail-biased) rather than dropped.
 * - The emitted trailer is measured exactly, so `renderedReplay` never exceeds the budget.
 * - Output order is stable-first: header, first prompt, older turns, newest turn, trailer.
 *
 * @primitive selectHistoryWithinBudget
 * @invariants `renderedReplay` <= `budgetBytes` UTF-8 bytes; latest user message always present;
 *   tool call/result pairs and older turns are kept whole or not at all; truncation cuts on
 *   grapheme boundaries with a `[… N chars omitted …]` marker; output is deterministic;
 *   `stablePrefix` derives its first-user line from the raw item text capped at
 *   `FIRST_USER_PREFIX_GRAPHEME_LIMIT` graphemes (never from the budget-truncated rendered
 *   line), so it is identical at any budget.
 * @consumers compileHandoffPacket, packages/engine/test/handoff-budget.test.ts
 */
export function selectHistoryWithinBudget(input: {
  readonly items: readonly HandoffReplayItem[];
  readonly coverageHeader: string;
  readonly budgetBytes: number;
}): HandoffHistorySelection {
  const { items, coverageHeader, budgetBytes } = input;
  const header = `${coverageHeader}\n${HANDOFF_INSTRUCTION_LINE}`;
  const plan = planSelection(items);
  const headerCost = utf8Bytes(header);

  // Upper bound on the trailer: widest counters plus the capped omitted-ID list.
  const digits = String(items.length);
  let reserve =
    utf8Bytes(`Selected ${digits} verbatim items; omitted ${digits} items.`) +
    Math.floor(budgetBytes / 8) +
    1;
  let rendered = renderSelection(
    plan,
    selectTurns(plan, budgetBytes - headerCost - reserve),
    budgetBytes,
  );
  for (let round = 0; round < MAX_TRAILER_ROUNDS; round++) {
    const exact = utf8Bytes(rendered.trailer) + 1;
    if (exact >= reserve) break;
    const candidate = renderSelection(
      plan,
      selectTurns(plan, budgetBytes - headerCost - exact),
      budgetBytes,
    );
    if (totalBytes(header, candidate) > budgetBytes) break;
    rendered = candidate;
    reserve = exact;
  }

  // Budget-independent `prefixHash` input: header plus the opening lines through the first
  // user prompt, taken from the raw items with the first prompt's text capped at a fixed
  // grapheme count. Budget truncation/omission of the rendered first line cannot change it.
  const rawFirstUserIndex = items.findIndex(
    (item) => item.role === 'user' && item.kind !== 'attachment',
  );
  const stableLines =
    rawFirstUserIndex >= 0
      ? items
          .slice(0, rawFirstUserIndex + 1)
          .map((item, index) =>
            renderItemLine(
              index === rawFirstUserIndex
                ? { ...item, text: firstGraphemes(item.text, FIRST_USER_PREFIX_GRAPHEME_LIMIT) }
                : item,
            ),
          )
      : [];
  const stablePrefix = [header, ...stableLines].join('\n');

  return {
    selected: rendered.selected,
    omittedItemIds: rendered.omittedItemIds,
    contextHeader: header,
    contextTrailer: rendered.trailer,
    renderedReplay: [header, ...rendered.bodyLines, rendered.trailer].join('\n'),
    stablePrefix,
    truncatedItemIds: rendered.truncatedItemIds,
    contextMessages: rendered.bodyMessages,
  };
}

/**
 * Compiles a deterministic, full-fidelity SQLite handoff packet for ACP <-> ACP and
 * ACP <-> direct-key harness switching (R11–R12). `prefixHash` covers only the
 * budget-independent opening — preset instructions, the coverage header, and the rendered
 * line of the raw first user prompt capped at `FIRST_USER_PREFIX_GRAPHEME_LIMIT` graphemes
 * (an untruncated excerpt, grapheme-safe) — so packets compiled with a different budget,
 * truncation, or omitted set still share a provider prompt-cache prefix.
 *
 * @primitive compileHandoffPacket
 * @invariants Stamps `packetVersion` (`HANDOFF_PACKET_VERSION = 2`); `prefixHash` is SHA-256 of
 *   preset instructions + header + that capped raw first-user excerpt (never the
 *   budget-truncated rendered first line); identical input yields byte-identical `packetJson`.
 * @consumers HandoffCompiler (full mode), packages/engine/test/handoff-budget.test.ts,
 *   packages/engine/test/acp-durable-handoff.test.ts
 */
export async function compileHandoffPacket(
  input: CompileHandoffInput,
): Promise<CompiledHandoffPacket> {
  const budgetBytes = clampHandoffBudget(input.budgetBytes);
  const rawItems = buildReplayItemsFromRows(input.rows, input.attachmentRefs ?? []);
  const coverageHeader = `Usagii context handoff for thread ${input.threadId} (${input.sourceRoute}${input.sourceHarnessId ? `:${input.sourceHarnessId}` : ''} -> ${input.targetRoute}${input.targetHarnessId ? `:${input.targetHarnessId}` : ''}).`;

  const {
    selected,
    omittedItemIds,
    contextHeader,
    contextTrailer,
    renderedReplay,
    stablePrefix,
    truncatedItemIds,
    contextMessages,
  } = selectHistoryWithinBudget({
    items: rawItems,
    coverageHeader,
    budgetBytes,
  });

  const digest = await sha256Hex(
    JSON.stringify({
      threadId: input.threadId,
      targetRoute: input.targetRoute,
      targetHarnessId: input.targetHarnessId,
      items: selected,
      omittedItemIds,
    }),
  );

  const prefixHash = await sha256Hex(
    JSON.stringify({
      packetVersion: HANDOFF_PACKET_VERSION,
      presetInstructions: input.presetInstructions ?? '',
      stablePrefix,
    }),
  );

  const packetJson = JSON.stringify({
    packetVersion: HANDOFF_PACKET_VERSION,
    packetId: input.packetId,
    threadId: input.threadId,
    sourceRoute: input.sourceRoute,
    sourceHarnessId: input.sourceHarnessId,
    targetRoute: input.targetRoute,
    targetHarnessId: input.targetHarnessId,
    digest,
    prefixHash,
    selectedCount: selected.length,
    omittedCount: omittedItemIds.length,
    omittedItemIds,
    truncatedItemIds,
    items: selected,
    contextHeader,
    contextTrailer,
    renderedReplay,
    contextMessages,
  });

  return {
    packetId: input.packetId,
    threadId: input.threadId,
    sourceRoute: input.sourceRoute,
    sourceHarnessId: input.sourceHarnessId,
    targetRoute: input.targetRoute,
    targetHarnessId: input.targetHarnessId,
    digest,
    prefixHash,
    selectedCount: selected.length,
    omittedCount: omittedItemIds.length,
    omittedItemIds,
    items: selected,
    renderedReplay,
    contextMessages,
    packetJson,
  };
}

export type HydratedHandoffStrategy =
  | 'cache-prefix-reuse'
  | 'lean-snapshot-replay'
  | 'warm-session-delta';

const HYDRATED_STRATEGIES = new Set<string>([
  'cache-prefix-reuse',
  'lean-snapshot-replay',
  'warm-session-delta',
]);

/**
 * @primitive HydratedHandoffPacket
 * @invariants Hydrated deterministically from stored SQLite packet JSON without re-querying journal rows; surfaces warm-session strategy and warmSessionId only when valid strings are present.
 * @consumers DurableChatService (ACP launch resume decision and prompt injection), packages/engine/test/handoff-hydrate-warm.test.ts
 */
export interface HydratedHandoffPacket {
  readonly renderedReplay: string;
  readonly contextMessages: readonly ContextMessage[];
  readonly targetProviderId?: string | null;
  readonly strategy?: HydratedHandoffStrategy;
  readonly warmSessionId?: string;
}

/**
 * @primitive hydrateStoredHandoffPacket
 * @invariants Hydrates replay prefix, context messages, and warm-session metadata (`strategy`, `warmSessionId`) deterministically from stored SQLite packet JSON without re-querying journal rows; malformed packets yield an empty replay rather than throwing.
 * @consumers DurableChatService (ACP launch resume decision and prompt injection), packages/engine/test/handoff-hydrate-warm.test.ts
 */
export function hydrateStoredHandoffPacket(packetJson: string): HydratedHandoffPacket {
  let parsed: unknown;
  try {
    parsed = JSON.parse(packetJson);
  } catch {
    return { renderedReplay: '', contextMessages: [] };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { renderedReplay: '', contextMessages: [] };
  }
  const record = parsed as {
    renderedReplay?: unknown;
    contextMessages?: unknown;
    targetProviderId?: unknown;
    strategy?: unknown;
    warmSessionId?: unknown;
  };
  const renderedReplay = typeof record.renderedReplay === 'string' ? record.renderedReplay : '';
  const contextMessages: ContextMessage[] = [];
  if (Array.isArray(record.contextMessages)) {
    for (const m of record.contextMessages) {
      if (
        m &&
        typeof m === 'object' &&
        ((m as { role?: unknown }).role === 'user' ||
          (m as { role?: unknown }).role === 'assistant') &&
        typeof (m as { content?: unknown }).content === 'string'
      ) {
        const msg = m as ContextMessage;
        contextMessages.push({
          role: msg.role,
          content: msg.content,
          ...(msg.pinned === true ? { pinned: true } : {}),
        });
      }
    }
  }
  const strategy =
    typeof record.strategy === 'string' && HYDRATED_STRATEGIES.has(record.strategy)
      ? (record.strategy as HydratedHandoffStrategy)
      : undefined;
  const warmSessionId =
    typeof record.warmSessionId === 'string' && record.warmSessionId.trim().length > 0
      ? record.warmSessionId
      : undefined;

  return {
    renderedReplay,
    contextMessages,
    ...(typeof record.targetProviderId === 'string' || record.targetProviderId === null
      ? { targetProviderId: record.targetProviderId }
      : {}),
    ...(strategy ? { strategy } : {}),
    ...(warmSessionId ? { warmSessionId } : {}),
  };
}
