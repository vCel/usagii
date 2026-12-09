import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteEventJournal } from '../src/db/event-journal';
import { openProfileDb } from '../src/db/open';
import { createTurnStore } from '../src/db/turn-store';

const principal = 'a'.repeat(64);

async function withStore(run: (store: ReturnType<typeof createTurnStore>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-turn-replay-'));
  try {
    const { db } = openProfileDb(join(dir, 'profile.db'));
    try {
      let time = 1_700_000_000_000;
      await run(createTurnStore(db, () => (time += 1)));
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const start = (store: ReturnType<typeof createTurnStore>, threadId: string, commandId: string) =>
  store.startTurn({
    principalId: principal,
    threadId,
    commandId,
    prompt: 'hi',
    presetId: 'builder',
    route: 'fake',
  });

describe('startTurn replay classification', () => {
  test('open is decided by the replayed turn’s own events, also past the first journal page', async () => {
    await withStore(async (store) => {
      const { threadId } = await store.createThread({
        principalId: principal,
        title: 'long',
        commandId: 'c-thread',
      });
      // Push the next turn's start past the first 128 journal events (two events per short turn).
      for (let i = 0; i < 70; i += 1) {
        const t = await start(store, threadId, i === 0 ? 'c-first' : `c-fill-${i}`);
        await store.finishTurn({
          principalId: principal,
          threadId,
          turnId: t.turnId,
          commandId: `c-fill-end-${i}`,
          status: 'completed',
          needsReview: false,
          reason: 'completed',
          usage: null,
        });
      }

      const late = await start(store, threadId, 'c-late');
      expect(late.replayed).toBeUndefined();
      const replayOpen = await start(store, threadId, 'c-late');
      expect(replayOpen).toMatchObject({ turnId: late.turnId, replayed: true, open: true });

      await store.finishTurn({
        principalId: principal,
        threadId,
        turnId: late.turnId,
        commandId: 'c-late-end',
        status: 'completed',
        needsReview: false,
        reason: 'completed',
        usage: null,
      });
      const replayEnded = await start(store, threadId, 'c-late');
      expect(replayEnded).toMatchObject({ turnId: late.turnId, replayed: true, open: false });

      // A turn that ended on page one is also never reported open.
      const replayFirst = await start(store, threadId, 'c-first');
      expect(replayFirst).toMatchObject({ replayed: true, open: false });
    });
  });

  test('a later turn.ended on a closed turn only raises needs_review (self-heal refusal)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-turn-review-'));
    try {
      const { db } = openProfileDb(join(dir, 'profile.db'));
      try {
        let time = 1_700_000_000_000;
        const store = createTurnStore(db, () => (time += 1));
        const { threadId } = await store.createThread({
          principalId: principal,
          title: 'review',
          commandId: 'c-thread',
        });
        const t = await start(store, threadId, 'c-turn');
        const end = (commandId: string, status: 'completed' | 'stopped', needsReview: boolean) =>
          store.finishTurn({
            principalId: principal,
            threadId,
            turnId: t.turnId,
            commandId,
            status,
            needsReview,
            reason: status === 'stopped' ? 'requested' : 'completed',
            usage: null,
          });
        const row = () =>
          db
            .query<{ status: string; needs_review: number }, [string]>(
              'SELECT status, needs_review FROM turn WHERE turn_id = ?1',
            )
            .get(t.turnId);
        await end('c-end', 'completed', false);
        expect(row()).toEqual({ status: 'completed', needs_review: 0 });
        await end('c-heal-fail', 'completed', true);
        expect(row()).toEqual({ status: 'completed', needs_review: 1 });
        // A later non-review end never clears the flag or rewrites the status.
        await end('c-late', 'stopped', false);
        expect(row()).toEqual({ status: 'completed', needs_review: 1 });
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a reused command id with a different request is a journal_conflict, also after the turn ended', async () => {
    await withStore(async (store) => {
      const { threadId } = await store.createThread({
        principalId: principal,
        title: 'conflict',
        commandId: 'c-thread',
      });
      const other = await store.createThread({
        principalId: principal,
        title: 'other',
        commandId: 'c-thread-2',
      });
      const first = await start(store, threadId, 'c-send');
      // A later start closes `first` with a synthetic turn.ended (changes the stored digest input).
      await start(store, threadId, 'c-next');
      const reuse = (input: Partial<Parameters<typeof store.startTurn>[0]>) =>
        store.startTurn({
          principalId: principal,
          threadId,
          commandId: 'c-send',
          prompt: 'hi',
          presetId: 'builder',
          route: 'fake',
          ...input,
        });
      await expect(reuse({ prompt: 'something else' })).rejects.toMatchObject({
        code: 'journal_conflict',
      });
      await expect(reuse({ presetId: 'reviewer' })).rejects.toMatchObject({
        code: 'journal_conflict',
      });
      await expect(reuse({ threadId: other.threadId })).rejects.toMatchObject({
        code: 'journal_conflict',
      });
      // A command id that belongs to a different operation is not a start receipt.
      await expect(reuse({ commandId: 'c-thread' })).rejects.toMatchObject({
        code: 'journal_conflict',
      });
      // The identical retry still replays the original receipt.
      expect(await reuse({})).toMatchObject({
        turnId: first.turnId,
        receipt: first.receipt,
        replayed: true,
        open: false,
      });
    });
  });

  test('text appended through the batch journal raises the byte-end projection appendText reads', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-turn-byte-end-'));
    try {
      const { db } = openProfileDb(join(dir, 'profile.db'));
      try {
        let time = 1_700_000_000_000;
        const store = createTurnStore(db, () => (time += 1));
        const { threadId } = await store.createThread({
          principalId: principal,
          title: 'bytes',
          commandId: 'c-thread',
        });
        const t = await start(store, threadId, 'c-turn');
        const append = (commandId: string, startByte: number) =>
          store.appendText({
            principalId: principal,
            threadId,
            turnId: t.turnId,
            commandId,
            startByte,
            text: 'd',
          });
        // Prime the store's cached path: after this, appendText reads only the projection (no
        // journal scan repairs it), so the assertions below depend on the batch projecting.
        await append('c-first', 0);
        await new SqliteEventJournal(db, () => (time += 1)).appendBatch(
          {
            commandId: 'c-batch',
            threadId,
            preset: { id: 'builder', version: 1 },
            entries: [
              {
                kind: 'text.range',
                eventId: 'batch-text',
                turnId: t.turnId,
                idempotencyKey: 'batch-text-key',
                payload: { startByte: 1, text: 'abc' },
              },
            ],
          },
          principal,
        );
        // An overlapping offset is refused; the true end (4) is accepted.
        await expect(append('c-overlap', 1)).rejects.toBeDefined();
        await append('c-next', 4);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a text.range with a fractional offset is a projection no-op, also for reconciliation (R8)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-turn-byte-frac-'));
    try {
      const { db } = openProfileDb(join(dir, 'profile.db'));
      try {
        let time = 1_700_000_000_000;
        const store = createTurnStore(db, () => (time += 1));
        const { threadId } = await store.createThread({
          principalId: principal,
          title: 'frac',
          commandId: 'c-thread',
        });
        const t = await start(store, threadId, 'c-turn');
        const journal = new SqliteEventJournal(db, () => (time += 1));
        // Accepted without the batch parser; must not roll back on the STRICT INTEGER column.
        expect(() =>
          journal.appendEvent({
            eventId: 'frac-text',
            threadId,
            turnId: t.turnId,
            kind: 'text.range',
            actorId: principal,
            idempotencyKey: 'frac-text-key',
            payload: { startByte: 0.5, text: 'x' },
          }),
        ).not.toThrow();
        const end = db
          .query<{ end: number }, [string]>(
            'SELECT committed_byte_end AS end FROM turn WHERE turn_id = ?1',
          )
          .get(t.turnId);
        expect(end?.end).toBe(0);
        // The reconciliation scan skips the malformed row: the next append starts at 0.
        await store.appendText({
          principalId: principal,
          threadId,
          turnId: t.turnId,
          commandId: 'c-text',
          startByte: 0,
          text: 'a',
        });
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a projection behind its journal (upgraded database) is reconciled before appendText', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-turn-byte-upgrade-'));
    try {
      const { db } = openProfileDb(join(dir, 'profile.db'));
      try {
        let time = 1_700_000_000_000;
        const store = createTurnStore(db, () => (time += 1));
        const { threadId } = await store.createThread({
          principalId: principal,
          title: 'upgrade',
          commandId: 'c-thread',
        });
        const t = await start(store, threadId, 'c-turn');
        await new SqliteEventJournal(db, () => (time += 1)).appendBatch(
          {
            commandId: 'c-old-batch',
            threadId,
            preset: { id: 'builder', version: 1 },
            entries: [
              {
                kind: 'text.range',
                eventId: 'old-text',
                turnId: t.turnId,
                idempotencyKey: 'old-text-key',
                payload: { startByte: 0, text: 'abc' },
              },
            ],
          },
          principal,
        );
        // An older engine's batch writer never raised the projection.
        db.run('UPDATE turn SET committed_byte_end = 0 WHERE turn_id = ?1', [t.turnId]);
        const append = (commandId: string, startByte: number) =>
          store.appendText({
            principalId: principal,
            threadId,
            turnId: t.turnId,
            commandId,
            startByte,
            text: 'd',
          });
        await expect(append('c-overlap', 0)).rejects.toBeDefined();
        await append('c-next', 3);
        await expect(append('c-overlap-2', 3)).rejects.toBeDefined();
        await append('c-next-2', 4);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a retransmission whose input hook rewrote differently still replays its stored receipt', async () => {
    await withStore(async (store) => {
      const { threadId } = await store.createThread({
        principalId: principal,
        title: 'raw',
        commandId: 'c-thread',
      });
      const send = (prompt: string, rawPrompt: string, commandId = 'c-send') =>
        store.startTurn({
          principalId: principal,
          threadId,
          commandId,
          prompt,
          rawPrompt,
          presetId: 'builder',
          route: 'fake',
        });
      const first = await send('hi (rewritten at 1)', 'hi');
      // Same command, same raw input; the hook's rewrite changed (e.g. a timestamp).
      expect(await send('hi (rewritten at 2)', 'hi')).toMatchObject({
        turnId: first.turnId,
        receipt: first.receipt,
        replayed: true,
      });
      // Different content under the same command id is still a conflict.
      await expect(send('hi (rewritten at 1)', 'something else')).rejects.toMatchObject({
        code: 'journal_conflict',
      });
      // A start without a raw input keeps exact matching on the prompt.
      const plain = await start(store, threadId, 'c-plain');
      await expect(send('hi (x)', 'hi', 'c-plain')).rejects.toMatchObject({
        code: 'journal_conflict',
      });
      // A resend of a legacy start (no digest stored) is still matched exactly, ignoring only
      // the incoming digest: the same prompt replays even when the resend carries a raw input.
      expect(await send('hi', 'hi', 'c-plain')).toMatchObject({
        turnId: plain.turnId,
        replayed: true,
      });
      expect(await start(store, threadId, 'c-plain')).toMatchObject({
        turnId: plain.turnId,
        replayed: true,
      });
    });
  });

  test('renderMode is part of the replay identity; a legacy row without it still replays (R9)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-turn-render-'));
    try {
      const { db } = openProfileDb(join(dir, 'profile.db'));
      try {
        let time = 1_700_000_000_000;
        const store = createTurnStore(db, () => (time += 1));
        const { threadId } = await store.createThread({
          principalId: principal,
          title: 'render',
          commandId: 'c-thread',
        });
        const send = (commandId: string, renderMode?: 'auto' | 'cards' | 'text-only' | null) =>
          store.startTurn({
            principalId: principal,
            threadId,
            commandId,
            prompt: 'hi',
            presetId: 'builder',
            route: 'fake',
            ...(renderMode !== undefined ? { renderMode } : {}),
          });
        const cards = await send('c-cards', 'cards');
        expect(await send('c-cards', 'cards')).toMatchObject({
          turnId: cards.turnId,
          replayed: true,
        });
        await expect(send('c-cards', 'text-only')).rejects.toMatchObject({
          code: 'journal_conflict',
        });
        await expect(send('c-cards')).rejects.toMatchObject({ code: 'journal_conflict' });
        // Absent / null normalise to `auto`.
        const auto = await send('c-auto');
        expect(await send('c-auto', null)).toMatchObject({ turnId: auto.turnId, replayed: true });
        expect(await send('c-auto', 'auto')).toMatchObject({ turnId: auto.turnId, replayed: true });
        // A row journaled before the render mode was recorded matches any retransmitted mode.
        const legacy = await send('c-legacy', 'cards');
        const row = db
          .query<{ seq: number; payload_json: string }, [string]>(
            `SELECT seq, payload_json FROM event_log WHERE turn_id = ?1 AND kind = 'turn.started'`,
          )
          .get(legacy.turnId);
        const payload = JSON.parse(row?.payload_json ?? '{}') as {
          agent: Record<string, unknown>;
        };
        delete payload.agent.renderMode;
        // Simulate an older engine's row (the append-only triggers are lifted for the edit).
        const triggers = db
          .query<{ name: string; sql: string }, []>(
            `SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'event_log'`,
          )
          .all();
        for (const t of triggers) db.run(`DROP TRIGGER ${t.name}`);
        db.run('UPDATE event_log SET payload_json = ?1 WHERE seq = ?2', [
          JSON.stringify(payload),
          row?.seq ?? 0,
        ]);
        for (const t of triggers) db.run(t.sql);
        expect(await send('c-legacy', 'cards')).toMatchObject({
          turnId: legacy.turnId,
          replayed: true,
        });
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a replay is matched before the persistence limit applies to the rewrite (R10)', async () => {
    await withStore(async (store) => {
      const { threadId } = await store.createThread({
        principalId: principal,
        title: 'limit',
        commandId: 'c-thread',
      });
      const send = (commandId: string, prompt: string) =>
        store.startTurn({
          principalId: principal,
          threadId,
          commandId,
          prompt,
          rawPrompt: 'hi',
          presetId: 'builder',
          route: 'fake',
        });
      const first = await send('c-send', 'hi (short rewrite)');
      const long = 'x'.repeat(20_000);
      expect(await send('c-send', long)).toMatchObject({ turnId: first.turnId, replayed: true });
      // A new turn still has to fit.
      await expect(send('c-new', long)).rejects.toMatchObject({ code: 'invalid_event' });
    });
  });

  test('concurrent starts with the same raw input but different rewrites both succeed (R11)', async () => {
    await withStore(async (store) => {
      const { threadId } = await store.createThread({
        principalId: principal,
        title: 'race-rewrite',
        commandId: 'c-thread',
      });
      const send = (prompt: string) =>
        store.startTurn({
          principalId: principal,
          threadId,
          commandId: 'c-same',
          prompt,
          rawPrompt: 'hi',
          presetId: 'builder',
          route: 'fake',
        });
      const [a, b] = await Promise.all([send('hi (at 1)'), send('hi (at 2)')]);
      expect(a.turnId).toBe(b.turnId);
      expect([a.replayed === true, b.replayed === true].filter(Boolean)).toHaveLength(1);
      // A genuinely different concurrent request is still a conflict.
      const other = (rawPrompt: string, commandId: string) =>
        store.startTurn({
          principalId: principal,
          threadId,
          commandId,
          prompt: rawPrompt,
          rawPrompt,
          presetId: 'builder',
          route: 'fake',
        });
      const results = await Promise.allSettled([other('one', 'c-diff'), other('two', 'c-diff')]);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    });
  });

  test('of two identical concurrent starts exactly one is new; the other is a replay', async () => {
    await withStore(async (store) => {
      const { threadId } = await store.createThread({
        principalId: principal,
        title: 'race',
        commandId: 'c-thread',
      });
      const [a, b] = await Promise.all([
        start(store, threadId, 'c-same'),
        start(store, threadId, 'c-same'),
      ]);
      expect(a.turnId).toBe(b.turnId);
      expect([a.replayed === true, b.replayed === true].filter(Boolean)).toHaveLength(1);
      const replay = a.replayed ? a : b;
      expect(replay.open).toBe(true);
    });
  });
});
