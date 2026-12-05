import { Database } from 'bun:sqlite';
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import {
  type BrowserTabsRestorePlan,
  DEFAULT_BLANK_TAB_URL,
  decodeMessage,
  encodeMessage,
  type Message,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import {
  createBrowserTabsStore,
  createLazyTabRestorer,
  isSafePersistableTabUrl,
  sanitizePersistedTabs,
} from '../src/db/browser-tabs-store';
import { currentSchemaVersion, runMigrations } from '../src/db/migrations';
import { m0012BrowserTabs } from '../src/db/migrations/0012-browser-tabs';
import { MIGRATIONS } from '../src/db/migrations/index';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { EnginePipeServer } from '../src/pipe-server';
import { BrowserTabsService } from '../src/preview/browser-tabs-service';

const scratchRoot = join(import.meta.dir, '..', '.tmp-test');
mkdirSync(scratchRoot, { recursive: true });
const tempDir = mkdtempSync(join(scratchRoot, 'browser-tabs-'));
afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

function memoryDb(): Database {
  const db = new Database(':memory:', { strict: true });
  runMigrations(db, MIGRATIONS);
  return db;
}

function uniquePipeName(): string {
  return `\\\\.\\pipe\\usagii-browser-tabs-${randomUUID()}`;
}

async function connectPipe(pipeName: string): Promise<{
  request: (msg: Message) => Promise<Message>;
  close: () => Promise<void>;
}> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection(pipeName);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });

  let buffer = '';
  const waiters = new Map<string, (msg: Message) => void>();

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line.length > 0) {
        const msg = decodeMessage(line);
        const waiter = waiters.get(msg.id);
        if (waiter) {
          waiters.delete(msg.id);
          waiter(msg);
        }
      }
      idx = buffer.indexOf('\n');
    }
  });

  return {
    request(msg) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out waiting for ${msg.id}`)), 4000);
        waiters.set(msg.id, (reply) => {
          clearTimeout(timer);
          resolve(reply);
        });
        socket.write(`${encodeMessage(msg)}\n`);
      });
    },
    close() {
      if (socket.destroyed || socket.closed) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        socket.once('close', () => resolve());
        socket.end();
      });
    },
  };
}

describe('S11.33 browser tabs persistence and lazy restore', () => {
  const servers: EnginePipeServer[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    while (workers.length > 0) {
      await workers.pop()?.close();
    }
  });

  test('migration v12 creates STRICT browser_tab_state table without disturbing projects and rolls back cleanly', () => {
    const db = new Database(':memory:', { strict: true });
    try {
      runMigrations(db, MIGRATIONS.slice(0, 11));
      db.run(
        `INSERT INTO project (project_id, name, root_path, env_kind, distro, default_branch, created_at, updated_at)
         VALUES ('proj-keep', 'Keep', 'C:\\\\keep', 'windows', NULL, 'main', 100, 100)`,
      );

      expect(runMigrations(db, [...MIGRATIONS.slice(0, 11), m0012BrowserTabs])).toEqual([12]);
      expect(currentSchemaVersion(db)).toBe(12);

      const strict = db
        .query<{ name: string; strict: number }, []>(
          "SELECT name, strict FROM pragma_table_list WHERE name = 'browser_tab_state'",
        )
        .get();
      expect(strict).toEqual({ name: 'browser_tab_state', strict: 1 });

      const projectRow = db
        .query<{ project_id: string }, []>(
          "SELECT project_id FROM project WHERE project_id = 'proj-keep'",
        )
        .get();
      expect(projectRow?.project_id).toBe('proj-keep');

      m0012BrowserTabs.down(db);
      const afterDown = db
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'browser_tab_state'",
        )
        .get();
      expect(afterDown).toBeNull();
      expect(
        db
          .query<{ project_id: string }, []>(
            "SELECT project_id FROM project WHERE project_id = 'proj-keep'",
          )
          .get()?.project_id,
      ).toBe('proj-keep');
    } finally {
      db.close();
    }
  });

  test('saves and loads {url, title, order, active} independently per project', () => {
    const db = memoryDb();
    try {
      let tick = 1000;
      const store = createBrowserTabsStore(db, () => ++tick);

      store.saveProjectTabs({
        projectId: 'proj-alpha',
        state: {
          tabs: [
            { url: 'https://alpha.test/second', title: 'Alpha 2', order: 1, active: true },
            { url: 'https://alpha.test/first', title: 'Alpha 1', order: 0, active: false },
          ],
        },
      });
      store.saveProjectTabs({
        projectId: 'proj-beta',
        state: {
          tabs: [{ url: 'https://beta.test/home', title: 'Beta', order: 0 }],
          activeIndex: 0,
        },
      });

      const alpha = store.loadProjectTabs({ projectId: 'proj-alpha' });
      expect(alpha).toEqual({
        tabs: [
          {
            url: 'https://alpha.test/first',
            title: 'Alpha 1',
            order: 0,
            active: false,
            loadMode: 'lazy',
          },
          {
            url: 'https://alpha.test/second',
            title: 'Alpha 2',
            order: 1,
            active: true,
            loadMode: 'eager',
          },
        ],
        activeIndex: 1,
        fallbackUsed: false,
      });

      const beta = store.loadProjectTabs({ projectId: 'proj-beta' });
      expect(beta).toEqual({
        tabs: [
          {
            url: 'https://beta.test/home',
            title: 'Beta',
            order: 0,
            active: true,
            loadMode: 'eager',
          },
        ],
        activeIndex: 0,
        fallbackUsed: false,
      });
    } finally {
      db.close();
    }
  });

  test('lazy restore loads ONLY the active tab at startup and loads others only when selected', async () => {
    const db = memoryDb();
    try {
      const store = createBrowserTabsStore(db, () => 2000);
      store.saveProjectTabs({
        projectId: 'proj-lazy',
        state: {
          tabs: [
            { url: 'https://example.test/one', title: 'One', order: 0 },
            { url: 'https://example.test/two', title: 'Two', order: 1 },
            { url: 'https://example.test/three', title: 'Three', order: 2 },
          ],
          activeIndex: 1,
        },
      });

      const plan = store.loadProjectTabs({ projectId: 'proj-lazy' });
      expect(plan.tabs.map((tab) => tab.loadMode)).toEqual(['lazy', 'eager', 'lazy']);

      const openedUrls: string[] = [];
      const switchedIds: string[] = [];
      let nextId = 0;

      const restorer = createLazyTabRestorer(plan, {
        async openTab(url) {
          openedUrls.push(url);
          return `preview-${nextId++}`;
        },
        async switchTab(tabId) {
          switchedIds.push(tabId);
        },
      });

      await restorer.start();
      expect(openedUrls).toEqual(['https://example.test/two']);
      expect(restorer.isLoaded(0)).toBe(false);
      expect(restorer.isLoaded(1)).toBe(true);
      expect(restorer.isLoaded(2)).toBe(false);

      await restorer.activate(2);
      expect(openedUrls).toEqual(['https://example.test/two', 'https://example.test/three']);
      expect(restorer.isLoaded(2)).toBe(true);

      await restorer.activate(2);
      expect(openedUrls).toEqual(['https://example.test/two', 'https://example.test/three']);
      expect(switchedIds).toEqual(['preview-1']);
    } finally {
      db.close();
    }
  });

  test('corrupt or partial persisted state fails closed to a single blank tab', () => {
    const db = memoryDb();
    try {
      const store = createBrowserTabsStore(db, () => 3000);

      expect(store.loadProjectTabs({ projectId: 'missing-proj' })).toEqual({
        tabs: [
          {
            url: DEFAULT_BLANK_TAB_URL,
            title: '',
            order: 0,
            active: true,
            loadMode: 'eager',
          },
        ],
        activeIndex: 0,
        fallbackUsed: true,
      });

      const corruptPayloads = [
        '{not-json',
        '{}',
        '{"tabs":[],"activeIndex":0}',
        '{"tabs":[{"url":"https://ok.test/","title":"Ok","order":0}],"activeIndex":4}',
        '{"tabs":[{"url":"https://ok.test/","order":0}],"activeIndex":0}',
        '{"tabs":[{"url":"https://ok.test/?token=tampered","title":"Tampered","order":0}],"activeIndex":0}',
      ];

      for (const raw of corruptPayloads) {
        db.query(
          `INSERT INTO browser_tab_state (project_id, state_json, updated_at)
           VALUES ('proj-corrupt', ?1, 3000)
           ON CONFLICT(project_id) DO UPDATE SET state_json = excluded.state_json`,
        ).run(raw);

        const loaded: BrowserTabsRestorePlan = store.loadProjectTabs({ projectId: 'proj-corrupt' });
        expect(loaded.fallbackUsed).toBe(true);
        expect(loaded.activeIndex).toBe(0);
        expect(loaded.tabs).toEqual([
          {
            url: DEFAULT_BLANK_TAB_URL,
            title: '',
            order: 0,
            active: true,
            loadMode: 'eager',
          },
        ]);
      }
    } finally {
      db.close();
    }
  });

  test('never stores secret-bearing URLs or disallowed schemes, using existing redactor', () => {
    const secretUrls = [
      'https://example.test/cb?token=supersecret123',
      'https://example.test/cb?api_key=mykey999',
      'https://example.test/cb?password=hunter2',
      'https://example.test/cb?secret=topsecret',
      'https://example.test/cb?session=sess123',
      'https://example.test/cb?cookie=ck123',
      'https://alice:pw123@example.test/app',
      'https://example.test/keys/sk-1234567890abcdef',
      'https://example.test/cb#token=fragsecret',
      'https://example.test/cb?token=abc%20secret',
      'file:///C:/Users/demo/secret.txt',
      'javascript:alert(1)',
      'tauri://localhost/index.html',
    ];

    for (const url of secretUrls) {
      expect(isSafePersistableTabUrl(url), `must reject ${url}`).toBe(false);
    }
    expect(isSafePersistableTabUrl('https://docs.example.test/guide?page=2')).toBe(true);
    expect(isSafePersistableTabUrl('http://127.0.0.1:4173/')).toBe(true);
    expect(isSafePersistableTabUrl(DEFAULT_BLANK_TAB_URL)).toBe(true);

    const db = memoryDb();
    try {
      const store = createBrowserTabsStore(db, () => 4000);
      store.saveProjectTabs({
        projectId: 'proj-secrets',
        state: {
          tabs: [
            { url: secretUrls[0] ?? '', title: 'Leak 1', order: 0 },
            { url: 'https://docs.example.test/guide?page=2', title: 'Safe Docs', order: 1 },
            { url: secretUrls[6] ?? '', title: 'Leak 2', order: 2 },
            { url: 'http://127.0.0.1:4173/', title: 'Token sk-1234567890abcdef', order: 3 },
          ],
          activeIndex: 2,
        },
      });

      const rawRow = db
        .query<{ state_json: string }, []>(
          "SELECT state_json FROM browser_tab_state WHERE project_id = 'proj-secrets'",
        )
        .get();
      expect(rawRow).toBeDefined();
      const rawJson = rawRow?.state_json ?? '';
      for (const secretNeedle of [
        'supersecret123',
        'mykey999',
        'hunter2',
        'topsecret',
        'pw123',
        'sk-1234567890abcdef',
        'fragsecret',
        'file:///',
        'javascript:',
        'tauri://',
      ]) {
        expect(rawJson).not.toContain(secretNeedle);
      }

      const loaded = store.loadProjectTabs({ projectId: 'proj-secrets' });
      expect(loaded.fallbackUsed).toBe(false);
      expect(loaded.tabs).toHaveLength(2);
      expect(loaded.tabs[0]?.url).toBe('https://docs.example.test/guide?page=2');
      expect(loaded.tabs[1]?.url).toBe('http://127.0.0.1:4173/');
      expect(loaded.tabs[1]?.title).toBe('Token [REDACTED]');

      // Saving ONLY secret-bearing URLs fails closed to a single blank tab.
      const onlySecrets = sanitizePersistedTabs({
        tabs: secretUrls.map((url, order) => ({ url, title: `S${order}`, order })),
        activeIndex: 0,
      });
      expect(onlySecrets).toEqual({
        tabs: [{ url: DEFAULT_BLANK_TAB_URL, title: '', order: 0 }],
        activeIndex: 0,
      });
    } finally {
      db.close();
    }
  });

  test('engine IPC saves and loads per-project tabs through SqliteWorkerClient and EnginePipeServer', async () => {
    const dbPath = join(tempDir, `tabs-${randomUUID()}.db`);
    const worker = new SqliteWorkerClient();
    workers.push(worker);
    await worker.open(dbPath);

    const browserTabs = new BrowserTabsService({ worker });
    const pipeName = uniquePipeName();
    const server = new EnginePipeServer({ pipeName, browserTabs });
    servers.push(server);
    await server.listen();

    const client = await connectPipe(pipeName);
    try {
      const saved = await client.request({
        v: PROTOCOL_VERSION,
        id: 'bt-save-1',
        type: 'browser.tabs.save',
        payload: {
          projectId: 'proj-ipc',
          state: {
            tabs: [
              { url: 'https://example.test/a', title: 'A', order: 0 },
              { url: 'https://example.test/b?token=secret999', title: 'Leak', order: 1 },
              { url: 'https://example.test/c', title: 'C', order: 2 },
            ],
            activeIndex: 2,
          },
        },
      });
      expect(saved.type).toBe('browser.tabs.state');
      if (saved.type === 'browser.tabs.state') {
        expect(saved.payload.projectId).toBe('proj-ipc');
        expect(saved.payload.fallbackUsed).toBe(false);
        expect(saved.payload.activeIndex).toBe(1);
        expect(saved.payload.tabs).toEqual([
          {
            url: 'https://example.test/a',
            title: 'A',
            order: 0,
            active: false,
            loadMode: 'lazy',
          },
          {
            url: 'https://example.test/c',
            title: 'C',
            order: 1,
            active: true,
            loadMode: 'eager',
          },
        ]);
      }

      const loaded = await client.request({
        v: PROTOCOL_VERSION,
        id: 'bt-load-1',
        type: 'browser.tabs.load',
        payload: { projectId: 'proj-ipc' },
      });
      expect(loaded.type).toBe('browser.tabs.state');
      if (loaded.type === 'browser.tabs.state') {
        expect(loaded.payload.tabs.map((t) => t.loadMode)).toEqual(['lazy', 'eager']);
      }

      const empty = await client.request({
        v: PROTOCOL_VERSION,
        id: 'bt-load-2',
        type: 'browser.tabs.load',
        payload: { projectId: 'proj-unknown' },
      });
      expect(empty.type).toBe('browser.tabs.state');
      if (empty.type === 'browser.tabs.state') {
        expect(empty.payload.fallbackUsed).toBe(true);
        expect(empty.payload.tabs).toEqual([
          {
            url: DEFAULT_BLANK_TAB_URL,
            title: '',
            order: 0,
            active: true,
            loadMode: 'eager',
          },
        ]);
      }
    } finally {
      await client.close();
    }
  }, 15_000);
});
