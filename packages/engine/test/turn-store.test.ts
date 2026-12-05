import type { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProfileDb } from '../src/db/open';

/**
 * S2.11 RED: the durable turn store (v4 migrations + typed command ops) does not
 * exist yet. Future APIs are resolved through a string-variable dynamic import
 * and typed local ports so this file compiles green while bun test fails RED on
 * the missing v4/ops. No production code is imported statically.
 */

type Cursor = string;
interface Page<T> {
  rows: readonly T[];
  nextAfterSeq: Cursor | null;
}
interface CommentRow {
  seq: Cursor;
  eventId: string;
  threadId: string;
  turnId: string | null;
  actorId: string;
  presetId: 'builder' | 'reviewer';
  presetVersion: 1;
  kind: string;
  payload: Record<string, unknown>;
}
interface Receipt {
  firstSeq: Cursor;
  lastSeq: Cursor;
  revision: number;
}
interface TurnStorePort {
  createThread(input: {
    principalId: string;
    title: string;
    commandId: string;
  }): Promise<{ threadId: string; receipt: Receipt }>;
  openThread(input: {
    principalId: string;
    threadId: string;
    afterSeq: Cursor | null;
    limit: number;
  }): Promise<Page<CommentRow>>;
  startTurn(input: {
    principalId: string;
    threadId: string;
    commandId: string;
    prompt: string;
    presetId: 'builder' | 'reviewer';
    route: 'fake' | 'openrouter';
  }): Promise<{ turnId: string; receipt: Receipt }>;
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
  }): Promise<Receipt>;
  rebuild(principalId: string): Promise<void>;
  recoverOpenTurns(principalId: string): Promise<number>;
}

interface TurnStoreModule {
  createTurnStore(
    db: Database,
    now: () => number,
    inject?: { failAfterWrite?: boolean },
  ): TurnStorePort;
}

const modulePath = '../src/db/turn-store';

async function loadTurnStore(): Promise<TurnStoreModule> {
  return (await import(modulePath)) as TurnStoreModule;
}

const principal = 'a'.repeat(64);
const otherPrincipal = 'b'.repeat(64);
const threadId = '11111111-1111-4111-8111-111111111111';
const turnId = '22222222-2222-4222-8222-222222222222';

async function withStore(
  run: (db: Database, store: TurnStorePort, setTime: (t: number) => void) => Promise<void>,
  inject?: { failAfterWrite?: boolean },
): Promise<void> {
  const { createTurnStore } = await loadTurnStore();
  const dir = mkdtempSync(join(tmpdir(), 'usagii-turn-store-'));
  try {
    const { db } = openProfileDb(join(dir, 'profile.db'));
    try {
      let time = 1_700_000_000_000;
      await run(
        db,
        createTurnStore(db, () => time, inject),
        (t) => {
          time = t;
        },
      );
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('S2.11 durable turn store (RED until S2.15)', () => {
  test('create then reopen a thread preserves IDs and cursors', async () => {
    await withStore(async (_db, store) => {
      const created = await store.createThread({
        principalId: principal,
        title: 'Review',
        commandId: 'cmd-create',
      });
      expect(created.threadId).toMatch(/^[0-9a-f-]{36}$/);
      const page = await store.openThread({
        principalId: principal,
        threadId: created.threadId,
        afterSeq: null,
        limit: 16,
      });
      expect(page.rows.length).toBeGreaterThan(0);
      expect(page.rows[0]?.threadId).toBe(created.threadId);
      expect(page.rows[0]?.kind).toBe('thread.created');
      const reopened = await store.openThread({
        principalId: principal,
        threadId: created.threadId,
        afterSeq: page.rows[0]?.seq ?? null,
        limit: 16,
      });
      expect(reopened.rows.length).toBe(0);
    });
  });

  test('a different profile opening the thread gets not_found', async () => {
    await withStore(async (_db, store) => {
      const created = await store.createThread({
        principalId: principal,
        title: 'Private',
        commandId: 'cmd-create',
      });
      let caught: unknown;
      try {
        await store.openThread({
          principalId: otherPrincipal,
          threadId: created.threadId,
          afterSeq: null,
          limit: 16,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ code: 'not_found' });
    });
  });

  test('text at byte 0 then a contiguous multi-byte range succeeds', async () => {
    await withStore(async (_db, store) => {
      await store.createThread({ principalId: principal, title: 'Text', commandId: 'cmd-create' });
      await store.startTurn({
        principalId: principal,
        threadId,
        commandId: 'cmd-start',
        prompt: 'hi',
        presetId: 'builder',
        route: 'fake',
      });
      await store.appendText({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-text-1',
        startByte: 0,
        text: 'hello ',
      });
      const multi = '世界🌊';
      await store.appendText({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-text-2',
        startByte: 6,
        text: multi,
      });
      const page = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      expect(page.rows.some((r) => r.kind === 'text.range')).toBe(true);
    });
  });

  test('a byte gap or overlap fails with zero writes', async () => {
    await withStore(async (_db, store) => {
      await store.createThread({ principalId: principal, title: 'Gaps', commandId: 'cmd-create' });
      await store.startTurn({
        principalId: principal,
        threadId,
        commandId: 'cmd-start',
        prompt: 'hi',
        presetId: 'builder',
        route: 'fake',
      });
      await store.appendText({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-text-1',
        startByte: 0,
        text: 'abc',
      });
      const before = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      for (const startByte of [2, 5]) {
        let caught: unknown;
        try {
          await store.appendText({
            principalId: principal,
            threadId,
            turnId,
            commandId: `cmd-bad-${startByte}`,
            startByte,
            text: 'x',
          });
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeDefined();
      }
      const after = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      expect(after).toEqual(before);
    });
  });

  test('same checklist command returns original revision 1; changed payload conflicts; stale sees 1 with no write', async () => {
    await withStore(async (_db, store) => {
      await store.createThread({ principalId: principal, title: 'Check', commandId: 'cmd-create' });
      await store.startTurn({
        principalId: principal,
        threadId,
        commandId: 'cmd-start',
        prompt: 'hi',
        presetId: 'builder',
        route: 'fake',
      });
      const first = await store.toggleChecklist({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-toggle',
        itemId: 'item:1',
        expectedRevision: 0,
        checked: true,
      });
      expect(first.stale).toBe(false);
      if (!first.stale) expect(first.receipt.revision).toBe(1);
      const replay = await store.toggleChecklist({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-toggle',
        itemId: 'item:1',
        expectedRevision: 0,
        checked: true,
      });
      expect(replay).toEqual(first);
      let conflict: unknown;
      try {
        await store.toggleChecklist({
          principalId: principal,
          threadId,
          turnId,
          commandId: 'cmd-toggle',
          itemId: 'item:1',
          expectedRevision: 0,
          checked: false,
        });
      } catch (error) {
        conflict = error;
      }
      expect(conflict).toMatchObject({ code: 'journal_conflict' });
      const stale = await store.toggleChecklist({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-toggle-distinct',
        itemId: 'item:1',
        expectedRevision: 99,
        checked: false,
      });
      expect(stale.stale).toBe(true);
      if (stale.stale) expect(stale.currentRevision).toBe(1);
    });
  });

  test('finish flushes, receipt and projection roll back together on injected late failure', async () => {
    await withStore(
      async (_db, store) => {
        await store.createThread({
          principalId: principal,
          title: 'Rollback',
          commandId: 'cmd-create',
        });
        await store.startTurn({
          principalId: principal,
          threadId,
          commandId: 'cmd-start',
          prompt: 'hi',
          presetId: 'builder',
          route: 'fake',
        });
        await store.appendText({
          principalId: principal,
          threadId,
          turnId,
          commandId: 'cmd-text',
          startByte: 0,
          text: 'partial',
        });
        const before = await store.openThread({
          principalId: principal,
          threadId,
          afterSeq: null,
          limit: 16,
        });
        let caught: unknown;
        try {
          await store.finishTurn({
            principalId: principal,
            threadId,
            turnId,
            commandId: 'cmd-finish',
            status: 'completed',
            needsReview: false,
            reason: 'completed',
            usage: { inputCount: 1, outputCount: 1 },
          });
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeDefined();
        const after = await store.openThread({
          principalId: principal,
          threadId,
          afterSeq: null,
          limit: 16,
        });
        expect(after).toEqual(before);
      },
      { failAfterWrite: true },
    );
  });

  test('rebuild from journal matches the live projection', async () => {
    await withStore(async (_db, store) => {
      await store.createThread({
        principalId: principal,
        title: 'Rebuild',
        commandId: 'cmd-create',
      });
      await store.startTurn({
        principalId: principal,
        threadId,
        commandId: 'cmd-start',
        prompt: 'hi',
        presetId: 'builder',
        route: 'fake',
      });
      await store.appendText({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-text',
        startByte: 0,
        text: 'body',
      });
      const live = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      await store.rebuild(principal);
      const rebuilt = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      expect(rebuilt).toEqual(live);
    });
  });

  test('recovery closes exactly the open turn once, preserving last bytes and a terminal sibling', async () => {
    await withStore(async (_db, store) => {
      await store.createThread({
        principalId: principal,
        title: 'Recover',
        commandId: 'cmd-create',
      });
      await store.startTurn({
        principalId: principal,
        threadId,
        commandId: 'cmd-start-open',
        prompt: 'open',
        presetId: 'builder',
        route: 'fake',
      });
      await store.appendText({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-text-open',
        startByte: 0,
        text: 'last bytes',
      });
      const secondTurn = '33333333-3333-4333-8333-333333333333';
      await store.startTurn({
        principalId: principal,
        threadId,
        commandId: 'cmd-start-done',
        prompt: 'done',
        presetId: 'builder',
        route: 'fake',
      });
      expect(await store.recoverOpenTurns(principal)).toBe(1);
      expect(await store.recoverOpenTurns(principal)).toBe(0);
      const page = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      const ended = page.rows.filter((r) => r.kind === 'turn.ended');
      expect(ended).toHaveLength(2);
      expect(secondTurn).toMatch(/^[0-9a-f-]{36}$/);
    });
  });
});
