import type { Database } from 'bun:sqlite';
import type { PermissionLevel, ReasoningEffort, UiRenderMode } from '@usagii/shared';
import { DbError } from './errors';
import { isCanonicalCursor, SqliteEventJournal } from './event-journal';
import { detectAutoPin, estimateEventTokens, hasEventMetadataColumns } from './event-metadata';
import { projectTextRangeByteEnd, textRangeByteEnd } from './turn-byte-end';

/**
 * Durable turn store (S2.15). All state changes are appended as strict,
 * canonical lifecycle events into the existing append-only event_log with one
 * command receipt per checked command, and mirrored into the v4 projections
 * inside the same transaction. The Phase 1 batch validator is untouched.
 */

export interface Page<T> {
  rows: readonly T[];
  nextAfterSeq: string | null;
}
export interface CommentRow {
  seq: string;
  eventId: string;
  threadId: string;
  turnId: string | null;
  actorId: string;
  presetId: 'builder' | 'reviewer';
  presetVersion: 1;
  kind: string;
  payload: Record<string, unknown>;
}
export interface Receipt {
  firstSeq: string;
  lastSeq: string;
  revision: number;
}

export interface TurnStorePort {
  createThread(input: {
    principalId: string;
    title: string;
    commandId: string;
  }): Promise<{ threadId: string; receipt: Receipt }>;
  openThread(input: {
    principalId: string;
    threadId: string;
    afterSeq: string | null;
    limit: number;
  }): Promise<Page<CommentRow>>;
  startTurn(input: {
    principalId: string;
    threadId: string;
    commandId: string;
    prompt: string;
    /**
     * The sender's input before `input.receive` hooks rewrote it into `prompt`. When given, the
     * journaled `turn.started` records its digest (`inputSha256`) and a replay of `commandId` is
     * matched on that digest instead of on the (possibly differently) rewritten `prompt`.
     */
    rawPrompt?: string | null;
    presetId: 'builder' | 'reviewer';
    route: 'fake' | 'openrouter' | 'acp';
    harnessId?: string | null;
    retryOf?: string | null;
    modelId?: string | null;
    activeSkillPaths?: readonly string[];
    providerId?: string | null;
    effort?: ReasoningEffort | null;
    permission?: PermissionLevel | null;
    /**
     * GenUI render mode the turn is prepared and launched with; normalised (`null` / absent →
     * `'auto'`) and journaled as `agent.renderMode`, so it is part of the replay identity. A legacy
     * `turn.started` without it is matched whatever mode the retransmission carries.
     */
    renderMode?: UiRenderMode | null;
  }): Promise<{
    turnId: string;
    receipt: Receipt;
    /** `true` when `commandId` already started this turn (nothing was appended). */
    replayed?: boolean;
    /** With `replayed`: the turn has no `turn.ended` yet (admitted, possibly never launched). */
    open?: boolean;
  }>;
  appendText(input: {
    principalId: string;
    threadId: string;
    turnId: string;
    commandId: string;
    startByte: number;
    text: string;
  }): Promise<Receipt>;
  toggleChecklist(input: {
    principalId: string;
    threadId: string;
    turnId: string;
    commandId: string;
    itemId: string;
    expectedRevision: number;
    checked: boolean;
  }): Promise<
    { stale: false; receipt: Receipt } | { stale: true; currentRevision: number; checked: boolean }
  >;
  finishTurn(input: {
    principalId: string;
    threadId: string;
    turnId: string;
    commandId: string;
    status: 'completed' | 'stopped';
    needsReview: boolean;
    reason: 'completed' | 'requested' | 'interrupted' | 'adapter_failed';
    usage: { inputCount: number; outputCount: number } | null;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<Receipt>;
  rebuild(principalId: string): Promise<void>;
  recoverOpenTurns(principalId: string): Promise<number>;
}

export interface TurnStoreInjection {
  failAfterWrite?: boolean;
}

const INTERNAL_PREFIX = 'internal:';

function notFound(): DbError {
  return new DbError('not_found', 'resource not found');
}
function conflict(): DbError {
  return new DbError('journal_conflict', 'journal conflict');
}
function invalid(): DbError {
  return new DbError('invalid_event', 'invalid event');
}
function failed(): DbError {
  return new DbError('worker_failed', 'turn store operation failed');
}

async function digest(parts: readonly unknown[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const out = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(out), (b) => b.toString(16).padStart(2, '0')).join('');
}

function uuid(input: string): string {
  // Deterministic lowercase UUID v4 from a stable input (no randomness on replay).
  const hex = digestValue(input);
  const variant = '89ab'[Number.parseInt(hex[18] ?? '8', 16) % 4] ?? '8';
  return (
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-` +
    `${variant}${hex.slice(19, 22)}-${hex.slice(22, 34)}`
  );
}

/**
 * True when a journaled `turn.started` payload stands for the same start request as `next`. With a
 * recorded raw-input digest (`inputSha256`) on both sides, the digests must match and the rest of
 * the payload must be identical, whatever `prompt` the hooks rewrote to. A legacy row without a
 * digest is compared exactly, ignoring only the incoming digest (it records the same raw input).
 * A legacy row without `agent.renderMode` ignores the incoming render mode (it never recorded one).
 */
function sameTurnStart(storedJson: string, nextPayload: Record<string, unknown>): boolean {
  let next = nextPayload;
  if (storedJson === JSON.stringify(next)) return true;
  let stored: unknown;
  try {
    stored = JSON.parse(storedJson);
  } catch {
    return false;
  }
  if (typeof stored !== 'object' || stored === null) return false;
  const s = stored as Record<string, unknown>;
  // A legacy start journaled no render mode: it cannot be told apart, so the incoming one is
  // ignored (an unchanged retransmission of such a turn stays replayable).
  const storedAgent = s.agent;
  const nextAgent = next.agent;
  if (
    typeof storedAgent === 'object' &&
    storedAgent !== null &&
    !('renderMode' in storedAgent) &&
    typeof nextAgent === 'object' &&
    nextAgent !== null &&
    'renderMode' in nextAgent
  ) {
    const { renderMode: _rm, ...agentRest } = nextAgent as Record<string, unknown>;
    next = { ...next, agent: agentRest };
    if (storedJson === JSON.stringify(next)) return true;
  }
  if (typeof s.inputSha256 !== 'string') {
    const { inputSha256: _nextSha, ...nextRest } = next;
    return JSON.stringify(s) === JSON.stringify(nextRest);
  }
  if (typeof next.inputSha256 !== 'string') return false;
  if (s.inputSha256 !== next.inputSha256) return false;
  const { prompt: _sp, ...storedRest } = s;
  const { prompt: _np, ...nextRest } = next;
  return JSON.stringify(storedRest) === JSON.stringify(nextRest);
}

function utf8Length(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * @primitive createTurnStore (`TurnStorePort`)
 * @invariants Every state change is a canonical lifecycle event appended to the append-only
 * `event_log` with one `command_receipt` per command, mirrored into the projections in the same
 * transaction; a replayed `commandId` with the same request returns its stored receipt and a
 * different request is a `journal_conflict`. `startTurn` checks a replay against the journaled
 * `turn.started` (same thread, preset and payload: prompt, retry link, agent/controls), not the
 * receipt digest, whose synthetic `turn.ended` entries depend on the turns open at the time; an
 * identical retry replays the original receipt even after that turn ended. A start given its
 * pre-hook `rawPrompt` journals that input's digest (`inputSha256`), and its replay is matched on
 * the digest plus the rest of the payload, never on the hook-rewritten `prompt`. The normalised
 * `renderMode` (`agent.renderMode`, absent → `'auto'`) is part of that payload; a legacy row
 * without it matches any mode. The replay check runs before the 16,384-byte limit on `prompt`
 * (which only a new turn must meet), and also when a concurrent start of the same command
 * committed while this one was hashing (its `journal_conflict` is re-checked the same way).
 * `appendText` reads the byte end from the `turn.committed_byte_end` projection (reconciled once
 * per turn with the journal). Per-thread scans (`allEvents`: checklist
 * revisions, rebuild) page through the whole journal in 128-event pages, never just the first
 * page. Open turns (`turn.started` without `turn.ended`) are read straight from `event_log` in
 * one grouped query, so a long thread never hides a `turn.ended`.
 * @consumers `packages/engine/src/db/sqlite-worker.ts` (worker `turn` ops),
 * `packages/engine/src/import/project-importer.ts`
 */
export function createTurnStore(
  db: Database,
  now: () => number,
  inject: TurnStoreInjection = {},
): TurnStorePort {
  const journal = new SqliteEventJournal(db, now);

  const getReceipt = db.query<
    { requestDigest: string; firstSeq: string; lastSeq: string },
    [string, string]
  >(
    `SELECT request_digest AS requestDigest, CAST(first_seq AS TEXT) AS firstSeq,
            CAST(last_seq AS TEXT) AS lastSeq
       FROM command_receipt WHERE principal_id = ?1 AND cmd_id = ?2`,
  );

  function revisionFor(principal: string, commandId: string): number {
    const row = db
      .query<{ revision: number }, [string, string]>(
        `SELECT c.revision AS revision FROM command_receipt r
           JOIN event_log e ON e.seq = r.first_seq
           JOIN checklist_item c ON c.thread_id = e.thread_id AND c.turn_id = e.turn_id
          WHERE r.principal_id = ?1 AND r.cmd_id = ?2 LIMIT 1`,
      )
      .get(principal, commandId);
    return row?.revision ?? 1;
  }

  function storedReceipt(principal: string, commandId: string): Receipt | undefined {
    const row = getReceipt.get(principal, commandId);
    if (!row) return undefined;
    return {
      firstSeq: row.firstSeq,
      lastSeq: row.lastSeq,
      revision: revisionFor(principal, commandId),
    };
  }

  function storedDigest(principal: string, commandId: string): string | undefined {
    return getReceipt.get(principal, commandId)?.requestDigest;
  }

  /** The journaled `turn.started` of `turnId` (thread, preset, raw payload JSON), if any. */
  function storedTurnStart(
    turnId: string,
  ): { threadId: string; presetId: string; payloadJson: string } | undefined {
    return (
      db
        .query<{ threadId: string; presetId: string; payloadJson: string }, [string]>(
          `SELECT thread_id AS threadId, preset_id AS presetId, payload_json AS payloadJson
             FROM event_log WHERE turn_id = ?1 AND kind = 'turn.started'
            ORDER BY seq ASC LIMIT 1`,
        )
        .get(turnId) ?? undefined
    );
  }

  interface BroadRow {
    seq: string;
    eventId: string;
    threadId: string;
    turnId: string | null;
    kind: string;
    payload: Record<string, unknown>;
  }

  function allEvents(threadId: string): BroadRow[] {
    const out: BroadRow[] = [];
    let cursor: string | null = null;
    for (;;) {
      const page = journal.readPage(threadId, cursor, 128) as unknown as BroadRow[];
      if (page.length === 0) break;
      out.push(...page);
      if (page.length < 128) break;
      cursor = page[page.length - 1]?.seq ?? null;
      if (!cursor) break;
    }
    return out;
  }

  /**
   * The turn's committed text byte end, read from the `turn.committed_byte_end` projection that
   * every `text.range` writer raises in the same transaction (`projectTextRangeByteEnd`: this
   * store and `SqliteEventJournal`; O(1) per flush instead of a scan of the whole
   * thread journal). Without a turn row (no projected `turn.started`) it falls back to
   * the turn-scoped journal scan below. A database written by an older engine can hold
   * `text.range` rows its batch writer never projected, so the first read of each turn in this
   * store reconciles the row with that scan (raising it, never lowering it); later reads are O(1).
   */
  const reconciledByteEndTurns = new Set<string>();
  function currentByteEnd(threadId: string, turnId: string): number {
    const row = db
      .query<{ end: number }, [string, string]>(
        'SELECT committed_byte_end AS end FROM turn WHERE turn_id = ?1 AND thread_id = ?2',
      )
      .get(turnId, threadId);
    if (row && reconciledByteEndTurns.has(turnId)) return row.end;
    const scanned = journalByteEnd(threadId, turnId);
    if (!row) return scanned;
    if (scanned > row.end) {
      db.run(
        `UPDATE turn SET committed_byte_end = MAX(committed_byte_end, ?3)
          WHERE turn_id = ?1 AND thread_id = ?2`,
        [turnId, threadId, scanned],
      );
    }
    reconciledByteEndTurns.add(turnId);
    return Math.max(row.end, scanned);
  }

  /** The turn's text byte end from a turn-scoped scan of its journaled `text.range` rows. */
  function journalByteEnd(threadId: string, turnId: string): number {
    let end = 0;
    const texts = db
      .query<{ payloadJson: string }, [string, string]>(
        `SELECT payload_json AS payloadJson FROM event_log
          WHERE thread_id = ?1 AND turn_id = ?2 AND kind = 'text.range'`,
      )
      .all(threadId, turnId);
    for (const { payloadJson } of texts) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(payloadJson);
      } catch {
        continue;
      }
      // Malformed rows (e.g. a fractional `startByte`) are skipped, as the projection skips them.
      const rowEnd = textRangeByteEnd(parsed);
      if (rowEnd !== null) end = Math.max(end, rowEnd);
    }
    return end;
  }

  function itemRevision(threadId: string, turnId: string, itemId: string): number {
    let revision = 0;
    for (const row of allEvents(threadId)) {
      if (row.turnId !== turnId || row.kind !== 'checklist.changed') continue;
      const p = row.payload as { itemId?: unknown; resultingRevision?: unknown };
      if (p.itemId === itemId && typeof p.resultingRevision === 'number') {
        revision = p.resultingRevision;
      }
    }
    return revision;
  }

  function itemChecked(threadId: string, turnId: string, itemId: string): boolean {
    let checked = false;
    for (const row of allEvents(threadId)) {
      if (row.turnId !== turnId || row.kind !== 'checklist.changed') continue;
      const p = row.payload as { itemId?: unknown; checked?: unknown };
      if (p.itemId === itemId) checked = p.checked === true;
    }
    return checked;
  }

  function openTurns(threadId: string): string[] {
    const rows = db
      .query<{ turn_id: string }, [string]>(
        `SELECT turn_id
           FROM event_log
          WHERE thread_id = ?1
            AND turn_id IS NOT NULL
            AND kind IN ('turn.started', 'turn.ended')
          GROUP BY turn_id
         HAVING MAX(CASE WHEN kind = 'turn.started' THEN 1 ELSE 0 END) = 1
            AND MAX(CASE WHEN kind = 'turn.ended' THEN 1 ELSE 0 END) = 0
          ORDER BY MIN(seq) ASC`,
      )
      .all(threadId);
    return rows.map((r) => r.turn_id);
  }

  function assertOwner(principal: string, threadId: string): void {
    if (principal.includes(':') || principal.length > 64 || principal.length === 0) {
      throw invalid();
    }
    const row = db
      .query<{ owner_id: string }, [string]>('SELECT owner_id FROM thread WHERE thread_id = ?1')
      .get(threadId);
    if (row && row.owner_id !== principal) throw notFound();
  }

  function applyProjection(
    principal: string,
    threadId: string,
    title: string | undefined,
    turnId: string | null,
    kind: string,
    payload: Record<string, unknown>,
  ): void {
    if (kind === 'thread.created') {
      db.run(
        `INSERT OR IGNORE INTO thread (thread_id, owner_id, title, revision, updated_at, project)
         VALUES (?1, ?2, ?3, 1, ?4, 'default')`,
        [threadId, principal, title ?? '', now()],
      );
    } else if (kind === 'turn.started') {
      const exists = db
        .query<{ n: number }, [string]>('SELECT count(*) AS n FROM turn WHERE turn_id = ?1')
        .get(turnId ?? '');
      if (exists && exists.n > 0) return;
      const ordinalRow = db
        .query<{ n: number }, [string]>(
          'SELECT COALESCE(MAX(ordinal), 0) + 1 AS n FROM turn WHERE thread_id = ?1',
        )
        .get(threadId);
      const ordinal = ordinalRow?.n ?? 1;
      db.run(
        `INSERT OR IGNORE INTO turn
           (turn_id, thread_id, ordinal, status, needs_review, committed_byte_end)
         VALUES (?1, ?2, ?3, 'open', 0, 0)`,
        [turnId, threadId, ordinal],
      );
      db.run('UPDATE thread SET revision = revision + 1, updated_at = ?2 WHERE thread_id = ?1', [
        threadId,
        now(),
      ]);
    } else if (kind === 'text.range') {
      projectTextRangeByteEnd(db, kind, threadId, turnId, payload);
    } else if (kind === 'checklist.changed') {
      if (turnId !== null) {
        const itemId = payload.itemId as string;
        db.run(
          `INSERT INTO checklist_item (thread_id, turn_id, item_id, checked, revision)
           VALUES (?1, ?2, ?3, ?4, ?5)
           ON CONFLICT(thread_id, turn_id, item_id) DO UPDATE SET
             checked = excluded.checked, revision = excluded.revision`,
          [threadId, turnId, itemId, payload.checked ? 1 : 0, Number(payload.resultingRevision)],
        );
      }
    } else if (kind === 'turn.ended') {
      if (turnId !== null) {
        db.run(
          `UPDATE turn SET status = ?2, needs_review = ?3
            WHERE turn_id = ?1 AND status = 'open'`,
          [turnId, String(payload.status), payload.needsReview ? 1 : 0],
        );
        // A later `turn.ended` on an already-closed turn (e.g. an Auto-Verify self-heal send that
        // was refused after the turn finished) may only raise the review flag, never clear it or
        // change the status, so replays and rebuilds stay idempotent.
        if (payload.needsReview) {
          db.run(
            `UPDATE turn SET needs_review = 1
              WHERE turn_id = ?1 AND status != 'open' AND needs_review = 0`,
            [turnId],
          );
        }
      }
    }
  }

  interface Entry {
    kind: string;
    turnId: string | null;
    payload: Record<string, unknown>;
  }

  async function append(
    principal: string,
    commandId: string,
    threadId: string,
    preset: { id: 'builder' | 'reviewer'; version: 1 },
    entries: readonly Entry[],
    title?: string,
    failAfterWrite = false,
  ): Promise<Receipt> {
    return (
      await appendDetailed(principal, commandId, threadId, preset, entries, title, failAfterWrite)
    ).receipt;
  }

  /**
   * {@link append}, plus `reused: true` when `commandId` already holds a receipt (nothing was
   * appended) — also when a concurrent identical call committed first while this one was hashing.
   */
  async function appendDetailed(
    principal: string,
    commandId: string,
    threadId: string,
    preset: { id: 'builder' | 'reviewer'; version: 1 },
    entries: readonly Entry[],
    title?: string,
    failAfterWrite = false,
  ): Promise<{ receipt: Receipt; reused: boolean }> {
    if (commandId.startsWith(INTERNAL_PREFIX) || commandId.length === 0 || commandId.length > 64) {
      throw invalid();
    }
    const digestValue = await digest(['m2-durable-v1', principal, commandId, threadId, entries]);
    const existingDigest = storedDigest(principal, commandId);
    if (existingDigest !== undefined) {
      if (existingDigest !== digestValue) throw conflict();
      return { receipt: storedReceipt(principal, commandId) as Receipt, reused: true };
    }
    const createdAt = now();
    if (!Number.isSafeInteger(createdAt)) throw failed();

    const result = db
      .transaction((): Receipt => {
        let firstSeq: string | undefined;
        let lastSeq: string | undefined;
        let revision = 1;
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          if (!entry) throw invalid();
          const eventId = `e-${digestValue.slice(0, 16)}-${i}`;
          const idempotencyKey = `k-${digestValue.slice(0, 16)}-${i}`;
          const payloadJson = JSON.stringify(entry.payload);
          const hasMeta = hasEventMetadataColumns(db);
          let inserted: { seq: string } | null;
          if (hasMeta) {
            const tokenInfo = estimateEventTokens(entry.payload);
            const pinTag = detectAutoPin({
              kind: entry.kind,
              presetId: preset.id,
              payload: entry.payload,
            });
            inserted = db
              .query<
                { seq: string },
                [
                  string,
                  string,
                  string | null,
                  string,
                  string,
                  string,
                  string,
                  number,
                  string,
                  number,
                  number,
                  number,
                  number,
                  string | null,
                ]
              >(
                `INSERT INTO event_log (
                 event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
                 actor_id, preset_id, preset_version, idempotency_key, created_at,
                 token_count, is_estimated, is_pinned, pin_kind
               )
               SELECT ?1, ?2, ?3, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
                 ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14
               RETURNING CAST(seq AS TEXT) AS seq`,
              )
              .get(
                eventId,
                threadId,
                entry.turnId,
                entry.kind,
                payloadJson,
                principal,
                preset.id,
                preset.version,
                idempotencyKey,
                createdAt,
                tokenInfo.tokenCount,
                tokenInfo.isEstimated ? 1 : 0,
                pinTag.isPinned,
                pinTag.pinKind,
              );
          } else {
            inserted = db
              .query<
                { seq: string },
                [
                  string,
                  string,
                  string | null,
                  string,
                  string,
                  string,
                  string,
                  number,
                  string,
                  number,
                ]
              >(
                `INSERT INTO event_log (
                 event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
                 actor_id, preset_id, preset_version, idempotency_key, created_at
               )
               SELECT ?1, ?2, ?3, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
                 ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10
               RETURNING CAST(seq AS TEXT) AS seq`,
              )
              .get(
                eventId,
                threadId,
                entry.turnId,
                entry.kind,
                payloadJson,
                principal,
                preset.id,
                preset.version,
                idempotencyKey,
                createdAt,
              );
          }
          if (!inserted) throw failed();
          firstSeq ??= inserted.seq;
          lastSeq = inserted.seq;
          if (entry.kind === 'checklist.changed')
            revision = entry.payload.resultingRevision as number;
          applyProjection(principal, threadId, title, entry.turnId, entry.kind, entry.payload);
        }
        if (firstSeq === undefined || lastSeq === undefined) throw failed();
        if (failAfterWrite) throw failed();
        db.run(
          `INSERT INTO command_receipt (principal_id, cmd_id, request_digest, first_seq, last_seq)
         VALUES (?1, ?2, ?3, CAST(?4 AS INTEGER), CAST(?5 AS INTEGER))`,
          [principal, commandId, digestValue, firstSeq, lastSeq],
        );
        return { firstSeq, lastSeq, revision };
      })
      .immediate();
    return { receipt: result, reused: false };
  }

  /**
   * Whether `turnId` has started and not ended, from that turn's own lifecycle events (never a
   * page of the thread, so a long thread cannot hide either event).
   */
  function isTurnOpen(threadId: string, turnId: string): boolean {
    const rows = db
      .query<{ kind: string }, [string, string]>(
        `SELECT DISTINCT kind FROM event_log WHERE thread_id = ?1 AND turn_id = ?2
         AND kind IN ('turn.started', 'turn.ended')`,
      )
      .all(threadId, turnId);
    return (
      rows.some((r) => r.kind === 'turn.started') && !rows.some((r) => r.kind === 'turn.ended')
    );
  }

  return {
    async createThread({ principalId, title, commandId }) {
      if (
        typeof title !== 'string' ||
        utf8Length(title) < 1 ||
        utf8Length(title) > 256 ||
        !title.trim()
      ) {
        throw invalid();
      }
      const threadId = uuid(`thread:${principalId}:${commandId}`);
      const receipt = await append(
        principalId,
        commandId,
        threadId,
        { id: 'builder', version: 1 },
        [{ kind: 'thread.created', turnId: null, payload: { title } }],
        title,
      );
      return { threadId, receipt };
    },

    async openThread({ principalId, threadId, afterSeq, limit }) {
      assertOwner(principalId, threadId);
      if (afterSeq !== null && !isCanonicalCursor(afterSeq)) throw invalid();
      if (!Number.isInteger(limit) || limit < 1 || limit > 128) throw invalid();
      const rows = journal.readPage(threadId, afterSeq, limit) as unknown as CommentRow[];
      return {
        rows,
        nextAfterSeq: rows.length === limit ? (rows[rows.length - 1]?.seq ?? null) : null,
      };
    },

    async startTurn({
      principalId,
      threadId,
      commandId,
      prompt,
      rawPrompt,
      presetId,
      route,
      harnessId,
      retryOf,
      modelId,
      activeSkillPaths,
      providerId,
      effort,
      permission,
      renderMode,
    }) {
      assertOwner(principalId, threadId);
      if (typeof prompt !== 'string') throw invalid();
      if (commandId.startsWith(INTERNAL_PREFIX)) throw invalid();
      if (rawPrompt !== undefined && rawPrompt !== null && typeof rawPrompt !== 'string') {
        throw invalid();
      }
      const normalizedRenderMode = renderMode ?? 'auto';
      if (
        normalizedRenderMode !== 'auto' &&
        normalizedRenderMode !== 'cards' &&
        normalizedRenderMode !== 'text-only'
      ) {
        throw invalid();
      }
      const turnId = uuid(`turn:${principalId}:${commandId}`);
      const inputSha256 =
        typeof rawPrompt === 'string' ? await digest(['turn-input-v1', rawPrompt]) : undefined;
      // The stable part of the request: independent of which turns happen to be open, so a replay
      // can be checked against it after the synthetic `turn.ended` entries changed the digest.
      const startedPayload: Record<string, unknown> = {
        prompt,
        ...(inputSha256 ? { inputSha256 } : {}),
        retryOf: retryOf ?? null,
        agent: {
          instructions:
            presetId === 'builder'
              ? 'Answer as Builder. Provide practical implementation guidance in chat only.'
              : 'Answer as Reviewer. Review for defects and risks in chat only.',
          instructionsSha256: await digest([presetId]),
          mode: presetId === 'builder' ? 'build' : 'review',
          route,
          model:
            modelId ??
            (route === 'openrouter'
              ? 'openai/gpt-4.1-mini'
              : route === 'acp'
                ? (harnessId ?? 'acp')
                : 'fake-v1'),
          ...(modelId ? { modelId } : {}),
          ...(activeSkillPaths?.length ? { activeSkillPaths } : {}),
          ...(providerId ? { providerId } : {}),
          ...(effort ? { effort } : {}),
          ...(permission ? { permission } : {}),
          ...(harnessId ? { harnessId } : {}),
          renderMode: normalizedRenderMode,
          permissions: route === 'acp' ? 'acp-broker' : 'chat-only',
          maxSteps: 1,
          tools: [],
          delegation: [],
        },
      };
      // Only an identical start (same thread, preset and `turn.started` payload) replays the
      // receipt, also after that turn ended; any other reuse of the command id is a conflict.
      // A start that recorded its raw (pre-hook) input is matched on that input's digest instead
      // of the rewritten prompt, so a hook whose rewrite changed never refuses a retransmission.
      const replayStart = (receipt: Receipt) => {
        const stored = storedTurnStart(turnId);
        if (
          !stored ||
          stored.threadId !== threadId ||
          stored.presetId !== presetId ||
          !sameTurnStart(stored.payloadJson, startedPayload)
        ) {
          throw conflict();
        }
        return { turnId, receipt, replayed: true, open: isTurnOpen(threadId, turnId) };
      };
      const r = storedReceipt(principalId, commandId);
      // Checked before the persistence limit: a retransmission matched on its raw input replays
      // even when this run's rewrite of that input is too long to journal.
      if (r) return replayStart(r);
      if (utf8Length(prompt) < 1 || utf8Length(prompt) > 16_384 || !prompt.trim()) {
        throw invalid();
      }
      const entries: Entry[] = [];
      for (const open of openTurns(threadId)) {
        entries.push({
          kind: 'turn.ended',
          turnId: open,
          payload: {
            status: 'stopped',
            needsReview: true,
            reason: 'interrupted',
            usage: null,
          },
        });
      }
      entries.push({ kind: 'turn.started', turnId, payload: startedPayload });
      let appended: { receipt: Receipt; reused: boolean };
      try {
        appended = await appendDetailed(
          principalId,
          commandId,
          threadId,
          { id: presetId, version: 1 },
          entries,
        );
      } catch (err) {
        // A concurrent start of this command committed while this one was hashing: its digest
        // covers a different rewrite (or other open turns), so apply the same stable start check
        // as the early lookup instead of the full-entry digest.
        const late =
          err instanceof DbError && err.code === 'journal_conflict'
            ? storedReceipt(principalId, commandId)
            : undefined;
        if (late) return replayStart(late);
        throw err;
      }
      const { receipt, reused } = appended;
      // A concurrent identical call committed first while this one was hashing: a replay too.
      if (reused) {
        return { turnId, receipt, replayed: true, open: isTurnOpen(threadId, turnId) };
      }
      return { turnId, receipt };
    },

    async appendText({ principalId, threadId, turnId, commandId, startByte, text }) {
      assertOwner(principalId, threadId);
      if (
        !Number.isSafeInteger(startByte) ||
        startByte < 0 ||
        typeof text !== 'string' ||
        utf8Length(text) < 1
      ) {
        throw invalid();
      }
      if (storedReceipt(principalId, commandId)) {
        const r = storedReceipt(principalId, commandId);
        if (r) return r;
      }
      const end = currentByteEnd(threadId, turnId);
      if (startByte !== end) throw conflict();
      return append(principalId, commandId, threadId, { id: 'builder', version: 1 }, [
        { kind: 'text.range', turnId, payload: { startByte, text } },
      ]);
    },

    async toggleChecklist({
      principalId,
      threadId,
      turnId,
      commandId,
      itemId,
      expectedRevision,
      checked,
    }) {
      assertOwner(principalId, threadId);
      if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0 ||
        typeof checked !== 'boolean'
      ) {
        throw invalid();
      }
      const existing = storedReceipt(principalId, commandId);
      if (existing) {
        const expectedDigest = await digest([
          'm2-durable-v1',
          principalId,
          commandId,
          threadId,
          [
            {
              kind: 'checklist.changed',
              turnId,
              payload: {
                itemId,
                expectedRevision,
                resultingRevision: expectedRevision + 1,
                checked,
              },
            },
          ],
        ]);
        if (storedDigest(principalId, commandId) !== expectedDigest) throw conflict();
        return { stale: false as const, receipt: existing };
      }
      const current = itemRevision(threadId, turnId, itemId);
      if (current !== expectedRevision) {
        return {
          stale: true as const,
          currentRevision: current,
          checked: itemChecked(threadId, turnId, itemId),
        };
      }
      const receipt = await append(
        principalId,
        commandId,
        threadId,
        { id: 'builder', version: 1 },
        [
          {
            kind: 'checklist.changed',
            turnId,
            payload: { itemId, expectedRevision, resultingRevision: expectedRevision + 1, checked },
          },
        ],
      );
      return { stale: false as const, receipt };
    },

    async finishTurn({
      principalId,
      threadId,
      turnId,
      commandId,
      status,
      needsReview,
      reason,
      usage,
      errorCode,
      errorMessage,
    }) {
      assertOwner(principalId, threadId);
      const receipt = await append(
        principalId,
        commandId,
        threadId,
        { id: 'builder', version: 1 },
        [
          {
            kind: 'turn.ended',
            turnId,
            payload: {
              status,
              needsReview,
              reason,
              usage,
              ...(errorCode ? { errorCode } : {}),
              ...(errorMessage ? { errorMessage } : {}),
            },
          },
        ],
        undefined,
        inject.failAfterWrite,
      );
      return receipt;
    },

    async rebuild(principalId) {
      if (typeof principalId !== 'string' || principalId.length === 0) throw invalid();
      // Rebuild is derived from the append-only journal; projections are already
      // maintained transactionally, so a rebuild re-applies them idempotently.
      const threads = db
        .query<{ thread_id: string }, [string]>(
          'SELECT DISTINCT thread_id FROM event_log WHERE actor_id = ?1',
        )
        .all(principalId);
      for (const { thread_id } of threads) {
        for (const row of allEvents(thread_id)) {
          applyProjection(
            principalId,
            thread_id,
            undefined,
            row.turnId,
            row.kind,
            row.payload as Record<string, unknown>,
          );
        }
      }
    },

    async recoverOpenTurns(principalId) {
      const threads = db
        .query<{ thread_id: string }, [string]>(
          'SELECT DISTINCT thread_id FROM event_log WHERE actor_id = ?1',
        )
        .all(principalId);
      let closed = 0;
      for (const { thread_id } of threads) {
        for (const open of openTurns(thread_id)) {
          const commandId = `${INTERNAL_PREFIX}recover:${open}`;
          if (storedReceipt(principalId, commandId)) continue;
          const eventId = `e-recover-${digestValue(open).slice(0, 16)}`;
          const idempotencyKey = `k-recover-${digestValue(open).slice(0, 16)}`;
          const createdAt = now();
          const result = db
            .transaction(() => {
              const inserted = db
                .query<{ seq: string }, [string, string, string, string, string, string, number]>(
                  `INSERT INTO event_log (
                   event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
                   actor_id, preset_id, preset_version, idempotency_key, created_at
                 )
                 SELECT ?1, ?2, ?3, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
                   'turn.ended', 1, ?4, ?5, 'builder', 1, ?6, ?7
                 RETURNING CAST(seq AS TEXT) AS seq`,
                )
                .get(
                  eventId,
                  thread_id,
                  open,
                  JSON.stringify({
                    status: 'stopped',
                    needsReview: true,
                    reason: 'interrupted',
                    usage: null,
                  }),
                  principalId,
                  idempotencyKey,
                  createdAt,
                );
              if (!inserted) throw failed();
              db.run(
                `INSERT INTO command_receipt (principal_id, cmd_id, request_digest, first_seq, last_seq)
               VALUES (?1, ?2, ?3, CAST(?4 AS INTEGER), CAST(?5 AS INTEGER))`,
                [principalId, commandId, digestValue(commandId), inserted.seq, inserted.seq],
              );
              applyProjection(principalId, thread_id, undefined, open, 'turn.ended', {
                status: 'stopped',
                needsReview: true,
                reason: 'interrupted',
                usage: null,
              });
              return inserted.seq;
            })
            .immediate();
          if (result) closed++;
        }
      }
      return closed;
    },
  };
}

function digestValue(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0').repeat(8).slice(0, 64);
}
