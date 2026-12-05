import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createUsageRailStore } from '../src/db/usage-rail-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { DurableChatService, type DurableInboundMessage } from '../src/turns/durable-chat';

function cmd<T extends DurableInboundMessage['type']>(
  type: T,
  payload: Extract<DurableInboundMessage, { type: T }>['payload'],
): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

function usageResult(msg: Message) {
  if (msg.type !== 'usage.settings.result') {
    throw new Error(`expected usage.settings.result but got ${msg.type}`);
  }
  return msg.payload;
}

describe('usage rail settings SQLite persistence (R5)', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function bootEngine(dbPath: string, blobDir: string) {
    const worker = new SqliteWorkerClient();
    await worker.open(dbPath);
    workers.push(worker);
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(blobDir),
      principalId: 'principal-usage-test',
      profileId: 'profile-usage-test',
    });
    return { worker, chat };
  }

  test('round-trips usage.settings.get/set and survives an engine restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-usage-rail-'));
    dirs.push(dir);
    const dbPath = join(dir, 'profile.sqlite');
    const blobDir = join(dir, 'blobs');

    const first = await bootEngine(dbPath, blobDir);
    const initial = usageResult(await first.chat.handleCommand(cmd('usage.settings.get', {})));
    expect(initial).toEqual({ settings: { version: 1, order: [], hidden: [] }, isDefault: true });

    const saved = usageResult(
      await first.chat.handleCommand(
        cmd('usage.settings.set', {
          settings: {
            version: 1,
            order: ['openrouter-credit', 'claude-quota', 'claude-quota'],
            hidden: ['stale-source'],
          },
        }),
      ),
    );
    expect(saved).toEqual({
      settings: {
        version: 1,
        order: ['openrouter-credit', 'claude-quota'],
        hidden: ['stale-source'],
      },
      isDefault: false,
    });

    await first.worker.close();
    workers.pop();

    const restarted = await bootEngine(dbPath, blobDir);
    const reloaded = usageResult(await restarted.chat.handleCommand(cmd('usage.settings.get', {})));
    expect(reloaded).toEqual(saved);
  });

  test('a corrupt row reads as defaults without throwing or logging its content', () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    db.run(
      `INSERT INTO usage_rail_settings (id, version, order_json, hidden_json, updated_at)
       VALUES (1, 1, 'not-json-secret-ish', '[]', 1)`,
    );
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const store = createUsageRailStore(db, () => 2);
      expect(store.getSettings()).toEqual({
        settings: { version: 1, order: [], hidden: [] },
        isDefault: false,
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).not.toContain('not-json-secret-ish');
      // A save repairs the row.
      store.saveSettings({ order: ['a'], hidden: [] });
      expect(store.getSettings().settings.order).toEqual(['a']);
    } finally {
      warn.mockRestore();
      db.close();
    }
  });

  test('saveSettings rejects invalid input and writes nothing', () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    try {
      const store = createUsageRailStore(db);
      expect(() => store.saveSettings({ order: ['  '] })).toThrow();
      expect(store.getSettings().isDefault).toBe(true);
    } finally {
      db.close();
    }
  });

  test('migration v27 creates the strict singleton table and down drops it', () => {
    const v27 = MIGRATIONS.find((m) => m.version === 27);
    expect(v27?.name).toBe('usage-rail-settings');
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    try {
      const table = db
        .query<{ strict: number }, []>(
          "SELECT strict FROM pragma_table_list WHERE name = 'usage_rail_settings'",
        )
        .get();
      expect(table?.strict).toBe(1);
      expect(() =>
        db.run(
          `INSERT INTO usage_rail_settings (id, version, order_json, hidden_json, updated_at)
           VALUES (2, 1, '[]', '[]', 1)`,
        ),
      ).toThrow();
      v27?.down(db);
      expect(
        db
          .query<{ n: number }, []>(
            "SELECT count(*) AS n FROM sqlite_master WHERE name = 'usage_rail_settings'",
          )
          .get()?.n,
      ).toBe(0);
    } finally {
      db.close();
    }
  });
});
