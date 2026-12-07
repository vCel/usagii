import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SUBAGENT_PROFILES, type Message } from '@usagii/shared';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createSubagentStore, createWorkerSubagentStore } from '../src/db/subagent-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { SubagentOrchestrator } from '../src/orchestrator/subagent-orchestrator';
import { DurableChatService, type DurableInboundMessage } from '../src/turns/durable-chat';

function cmd<T extends DurableInboundMessage['type']>(
  type: T,
  payload: Extract<DurableInboundMessage, { type: T }>['payload'],
): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

type PayloadOf<T extends Message['type']> =
  Extract<Message, { type: T }> extends { readonly payload: infer P } ? P : never;

function payloadOf<T extends Message['type']>(msg: Message, type: T): PayloadOf<T> {
  if (msg.type !== type) {
    throw new Error(`expected ${type} but got ${msg.type}: ${JSON.stringify(msg.payload)}`);
  }
  return Reflect.get(msg, 'payload') as PayloadOf<T>;
}

describe('Subagent settings SQLite persistence & live orchestrator sync (R11, AC6)', () => {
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
    const orchestrator = new SubagentOrchestrator({
      store: createWorkerSubagentStore(worker),
      releaseOrphanedClaims: false,
    });
    await orchestrator.startupMaintenance();
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(blobDir),
      principalId: 'principal-settings-test',
      profileId: 'profile-settings-test',
      subagentOrchestrator: orchestrator,
    });
    return { worker, orchestrator, chat };
  }

  test('round-trips subagents.settings.get/set, applies the concurrency cap live, and survives restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-subagent-settings-'));
    dirs.push(dir);
    const dbPath = join(dir, 'profile.sqlite');
    const blobDir = join(dir, 'blobs');

    const first = await bootEngine(dbPath, blobDir);
    const initial = payloadOf(
      await first.chat.handleCommand(cmd('subagents.settings.get', {})),
      'subagents.settings.result',
    );
    expect(initial.isDefault).toBe(true);
    expect(initial.settings.enableSubagents).toBe(true);
    expect(initial.settings.maxConcurrency).toBe(4);
    expect(first.orchestrator.getEffectiveMaxParallel()).toBe(4);

    const updatedProfiles = DEFAULT_SUBAGENT_PROFILES.map((p) =>
      p.id === 'explore' ? { ...p, harnessId: 'opencode', modelId: 'gpt-4.1-mini' } : p,
    );
    const saved = payloadOf(
      await first.chat.handleCommand(
        cmd('subagents.settings.set', {
          settings: {
            enableSubagents: true,
            maxConcurrency: 3,
            profiles: updatedProfiles,
          },
        }),
      ),
      'subagents.settings.result',
    );
    expect(saved.isDefault).toBe(false);
    expect(saved.settings.enableSubagents).toBe(true);
    expect(saved.settings.maxConcurrency).toBe(3);
    // Live orchestrator updated immediately without restart.
    expect(first.orchestrator.getEffectiveMaxParallel()).toBe(3);

    // Close and simulate full engine restart on the same SQLite profile.
    await first.worker.close();
    workers.pop();

    const restarted = await bootEngine(dbPath, blobDir);
    expect(restarted.orchestrator.getEffectiveMaxParallel()).toBe(3);
    const reloaded = payloadOf(
      await restarted.chat.handleCommand(cmd('subagents.settings.get', {})),
      'subagents.settings.result',
    );
    expect(reloaded.isDefault).toBe(false);
    expect(reloaded.settings.enableSubagents).toBe(true);
    expect(reloaded.settings.maxConcurrency).toBe(3);
    expect(reloaded.settings.profiles.find((p) => p.id === 'explore')?.harnessId).toBe('opencode');
  });

  test('an explicitly saved enableSubagents: false survives restart (the true default never overrides it)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-subagent-settings-off-'));
    dirs.push(dir);
    const dbPath = join(dir, 'profile.sqlite');
    const blobDir = join(dir, 'blobs');

    const first = await bootEngine(dbPath, blobDir);
    const saved = payloadOf(
      await first.chat.handleCommand(
        cmd('subagents.settings.set', {
          settings: {
            enableSubagents: false,
            maxConcurrency: 4,
            profiles: [...DEFAULT_SUBAGENT_PROFILES],
          },
        }),
      ),
      'subagents.settings.result',
    );
    expect(saved.isDefault).toBe(false);
    expect(saved.settings.enableSubagents).toBe(false);
    await first.worker.close();
    workers.pop();

    const restarted = await bootEngine(dbPath, blobDir);
    const reloaded = payloadOf(
      await restarted.chat.handleCommand(cmd('subagents.settings.get', {})),
      'subagents.settings.result',
    );
    expect(reloaded.isDefault).toBe(false);
    expect(reloaded.settings.enableSubagents).toBe(false);
  });

  test('a corrupt stored profile row does not break settings.get or startup maintenance', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-subagent-settings-corrupt-'));
    dirs.push(dir);
    const dbPath = join(dir, 'profile.sqlite');
    const blobDir = join(dir, 'blobs');

    const first = await bootEngine(dbPath, blobDir);
    await first.chat.handleCommand(
      cmd('subagents.settings.set', {
        settings: {
          enableSubagents: true,
          maxConcurrency: 3,
          profiles: [...DEFAULT_SUBAGENT_PROFILES],
        },
      }),
    );
    await first.worker.close();
    workers.pop();

    const raw = new Database(dbPath);
    insertCorruptProfileRow(raw, 'zz-corrupt', '{"SECRET_CONTENT":');
    raw.close();

    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const restarted = await bootEngine(dbPath, blobDir);
      expect(restarted.orchestrator.getEffectiveMaxParallel()).toBe(3);
      const reloaded = payloadOf(
        await restarted.chat.handleCommand(cmd('subagents.settings.get', {})),
        'subagents.settings.result',
      );
      expect(reloaded.settings.profiles.map((p) => p.id)).toEqual(
        DEFAULT_SUBAGENT_PROFILES.map((p) => p.id).sort(),
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe('Per-role settings and user dispatch', () => {
  test.each([
    { masterEnabled: true, envOverride: false },
    { masterEnabled: false, envOverride: true },
  ])('refuses a saved disabled role before workspace lookup (%j)', async (switches) => {
    using db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const profiles = DEFAULT_SUBAGENT_PROFILES.map((p) =>
      p.id === 'implement' ? { ...p, enabled: false } : p,
    );
    createSubagentStore(db).saveSettings({
      enableSubagents: switches.masterEnabled,
      maxConcurrency: 4,
      profiles,
    });
    const orchestrator = new SubagentOrchestrator({
      store: createSubagentStore(db),
      releaseOrphanedClaims: false,
    });
    const acpOp = mock(async () => null);
    const chat = new DurableChatService({
      worker: { acpOp } as unknown as SqliteWorkerClient,
      blobStore: new DiskBlobStore(tmpdir()),
      principalId: 'principal-settings-test',
      profileId: 'profile-settings-test',
      subagentOrchestrator: orchestrator,
      subagentBridgeEnvOverride: switches.envOverride,
    });

    expect((await orchestrator.getSettings()).settings.profiles).toEqual(profiles);

    const res = payloadOf(
      await chat.handleCommand(
        cmd('subagent.dispatch', {
          threadId: randomUUID(),
          profileId: 'implement',
          task: 'Edit a file',
        }),
      ),
      'subagent.dispatch.result',
    );
    expect(res).toMatchObject({
      ok: false,
      status: 'refused',
      errorCode: 'profile_disabled',
    });
    expect(res.summary).toEndWith('Enabled profiles: explore, review, verify.');
    expect(acpOp).not.toHaveBeenCalled();
  });
});

function insertCorruptProfileRow(db: Database, id: string, profileJson: string): void {
  db.query(
    `INSERT INTO subagent_profiles (
      profile_id, name, role, role_kind, harness_id, provider_id, model_id, workspace_mode, profile_json, updated_at
    ) VALUES (?, 'x', 'x', 'explore', 'x', 'x', 'x', 'read_only', ?, 1)`,
  ).run(id, profileJson);
}

describe('SubagentStore.getSettings tolerates corrupt profile rows', () => {
  function freshDb(): Database {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    return db;
  }

  test('skips a corrupt row, keeps valid ones, and warns with the row id only', () => {
    const db = freshDb();
    const store = createSubagentStore(db);
    store.saveSettings({
      enableSubagents: true,
      maxConcurrency: 4,
      profiles: [...DEFAULT_SUBAGENT_PROFILES],
    });
    insertCorruptProfileRow(db, 'bad-json', '{"SECRET_CONTENT":');
    insertCorruptProfileRow(db, 'bad-shape', '{"id":"bad-shape","SECRET_CONTENT":true}');

    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { settings, isDefault } = store.getSettings();
      expect(isDefault).toBe(false);
      expect(settings.enableSubagents).toBe(true);
      expect(settings.maxConcurrency).toBe(4);
      expect(settings.profiles.map((p) => p.id).sort()).toEqual(
        DEFAULT_SUBAGENT_PROFILES.map((p) => p.id).sort(),
      );
      expect(store.listProfiles()).toHaveLength(DEFAULT_SUBAGENT_PROFILES.length);
      const logged = warn.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
      expect(logged).toContain('bad-json');
      expect(logged).toContain('bad-shape');
      expect(logged).not.toContain('SECRET_CONTENT');
    } finally {
      warn.mockRestore();
      db.close();
    }
  });

  test('falls back to default profiles when every stored row is corrupt', () => {
    const db = freshDb();
    const store = createSubagentStore(db);
    insertCorruptProfileRow(db, 'only-bad', 'not json');

    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { settings, isDefault } = store.getSettings();
      // Rows exist, so this is not a pristine DB: do not invite the UI's legacy import.
      expect(isDefault).toBe(false);
      expect(settings.profiles.map((p) => p.id)).toEqual(
        DEFAULT_SUBAGENT_PROFILES.map((p) => p.id),
      );
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      db.close();
    }
  });
});

describe("SubagentStore legacy 'direct-api' harness rows", () => {
  test("reads a stored 'direct-api' profile row as 'inherit' and re-saves it as 'inherit'", () => {
    const db = new Database(':memory:', { strict: true });
    try {
      runMigrations(db, MIGRATIONS);
      const store = createSubagentStore(db);
      const explore = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'explore');
      if (!explore) throw new Error('missing explore');
      // A row written before the rename: raw JSON and column both say 'direct-api'.
      const legacyJson = JSON.stringify({ ...explore, harnessId: 'direct-api' });
      db.query(
        `INSERT INTO subagent_profiles (
          profile_id, name, role, role_kind, harness_id, provider_id, model_id, workspace_mode, profile_json, updated_at
        ) VALUES ('explore', 'Explore', 'r', 'explore', 'direct-api', 'openrouter', 'm', 'read_only', ?, 1)`,
      ).run(legacyJson);

      expect(store.getProfile('explore')?.harnessId).toBe('inherit');
      expect(store.listProfiles()[0]?.harnessId).toBe('inherit');
      const { settings } = store.getSettings();
      expect(settings.profiles.find((p) => p.id === 'explore')?.harnessId).toBe('inherit');

      store.saveSettings(settings);
      const row = db
        .query<{ harness_id: string; profile_json: string }, []>(
          "SELECT harness_id, profile_json FROM subagent_profiles WHERE profile_id = 'explore'",
        )
        .get();
      expect(row?.harness_id).toBe('inherit');
      expect(row?.profile_json).not.toContain('direct-api');

      // upsertProfile normalises too.
      store.upsertProfile({ ...explore, harnessId: 'direct-api' });
      const upserted = db
        .query<{ harness_id: string }, []>(
          "SELECT harness_id FROM subagent_profiles WHERE profile_id = 'explore'",
        )
        .get();
      expect(upserted?.harness_id).toBe('inherit');
    } finally {
      db.close();
    }
  });
});

describe('Migration v26 (subagent-enabled)', () => {
  test('upgrades a v25 DB: keeps maxConcurrency, drops allow_swarm, starts with enabled=false', () => {
    const db = new Database(':memory:', { strict: true });
    try {
      const v25 = MIGRATIONS.filter((m) => m.version <= 25);
      runMigrations(db, v25);
      db.query(
        'INSERT INTO subagent_settings (id, allow_swarm, max_concurrency, updated_at) VALUES (1, 1, 2, 5)',
      ).run();

      runMigrations(db, MIGRATIONS);
      const columns = db
        .query<{ name: string }, []>('PRAGMA table_info(subagent_settings)')
        .all()
        .map((c) => c.name);
      expect(columns).toContain('enabled');
      expect(columns).not.toContain('allow_swarm');

      const store = createSubagentStore(db);
      const { settings, isDefault } = store.getSettings();
      expect(isDefault).toBe(false);
      expect(settings.enableSubagents).toBe(false);
      expect(settings.maxConcurrency).toBe(2);

      // v26 accepts a sequential cap of 1 (v25's CHECK was 2..4).
      const saved = store.saveSettings({
        enableSubagents: true,
        maxConcurrency: 1,
        profiles: [...DEFAULT_SUBAGENT_PROFILES],
      });
      expect(saved.maxConcurrency).toBe(1);
      expect(store.getSettings().settings).toMatchObject({
        enableSubagents: true,
        maxConcurrency: 1,
      });
      expect(() =>
        db.query('UPDATE subagent_settings SET max_concurrency = 5 WHERE id = 1').run(),
      ).toThrow();
      expect(() =>
        db.query('UPDATE subagent_settings SET enabled = 2 WHERE id = 1').run(),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  test('down rebuilds the v25 shape (allow_swarm derived, max_concurrency clamped to >= 2)', () => {
    const db = new Database(':memory:', { strict: true });
    try {
      runMigrations(db, MIGRATIONS);
      db.query(
        'INSERT INTO subagent_settings (id, enabled, max_concurrency, updated_at) VALUES (1, 1, 1, 5)',
      ).run();
      const v26 = MIGRATIONS.find((m) => m.version === 26);
      if (!v26) throw new Error('missing v26');
      v26.down(db);
      const row = db
        .query<{ allow_swarm: number; max_concurrency: number }, []>(
          'SELECT allow_swarm, max_concurrency FROM subagent_settings WHERE id = 1',
        )
        .get();
      expect(row).toEqual({ allow_swarm: 0, max_concurrency: 2 });
    } finally {
      db.close();
    }
  });
});
