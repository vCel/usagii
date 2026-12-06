import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AppearanceSettings,
  type AppearanceState,
  BUILTIN_THEMES,
  DEFAULT_APPEARANCE_SETTINGS,
  evaluateThemeContrast,
  type ThemeColorMap,
  type ThemeSnapshot,
} from '@usagii/shared';
import { type OpenedInWorker, SqliteWorkerClient } from '../src/db/worker-client';

interface AppearanceWorkerPort {
  open(path: string): Promise<OpenedInWorker>;
  close(): Promise<void>;
  getState(): Promise<AppearanceState>;
  updateSettings(settings: AppearanceSettings): Promise<AppearanceState>;
  putTheme(theme: ThemeSnapshot): Promise<ThemeSnapshot>;
  deleteTheme(themeId: string): Promise<AppearanceState>;
}

const scratchRoot = join(import.meta.dir, '..', '.tmp-test');
mkdirSync(scratchRoot, { recursive: true });
const dir = mkdtempSync(join(scratchRoot, 'appearance-worker-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const DARK_THEME_ID = `import-${'a'.repeat(64)}`;
const UNKNOWN_THEME_ID = `import-${'f'.repeat(64)}`;
const DIGEST_V1 = '1'.repeat(64);
const NONEXISTENT_DARK_SOURCE = 'Z:\\__usagii_nonexistent_source__\\themes\\worker-dark.jsonc';

function asAppearanceWorker(client: SqliteWorkerClient): AppearanceWorkerPort {
  const candidate = client as unknown as Partial<AppearanceWorkerPort>;
  if (
    typeof candidate.getState !== 'function' ||
    typeof candidate.updateSettings !== 'function' ||
    typeof candidate.putTheme !== 'function' ||
    typeof candidate.deleteTheme !== 'function'
  ) {
    throw new Error(
      'SqliteWorkerClient is missing appearance methods (getState, updateSettings, putTheme, deleteTheme)',
    );
  }
  return candidate as AppearanceWorkerPort;
}

async function withWorkerClient(
  fn: (worker: AppearanceWorkerPort) => Promise<void>,
): Promise<void> {
  const client = new SqliteWorkerClient();
  try {
    const worker = asAppearanceWorker(client);
    await fn(worker);
  } finally {
    await client.close();
  }
}

// Bun 1.4.0: .rejects on Worker-RPC promises stalls the next Worker reply (see ruled-out.md).
async function expectWorkerRejection(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeDefined();
  expect(caught).toMatchObject({ code });
}

function makeDarkSnapshot(): ThemeSnapshot {
  const tokens: ThemeColorMap = {
    ...BUILTIN_THEMES['usagii-dark'],
    '--ura-bg-canvas': '#181614',
    '--ura-accent-fg': '#D97757',
  };
  return {
    themeId: DARK_THEME_ID,
    label: 'Worker Custom Dark',
    sourcePath: NONEXISTENT_DARK_SOURCE,
    sourceApp: 'file',
    digest: DIGEST_V1,
    slotKind: 'dark',
    tokens,
    tokenColors: [
      {
        name: 'Comment',
        scope: 'comment',
        settings: { foreground: '#8A8077', fontStyle: 'italic' },
      },
    ],
    failingAaPairs: evaluateThemeContrast(tokens),
  };
}

describe('SqliteWorkerClient appearance operations', () => {
  test('rejects every appearance operation with worker_failed before open without hanging', async () => {
    await withWorkerClient(async (worker) => {
      const snapshot = makeDarkSnapshot();
      await expectWorkerRejection(worker.getState(), 'worker_failed');
      await expectWorkerRejection(
        worker.updateSettings(DEFAULT_APPEARANCE_SETTINGS),
        'worker_failed',
      );
      await expectWorkerRejection(worker.putTheme(snapshot), 'worker_failed');
      await expectWorkerRejection(worker.deleteTheme(snapshot.themeId), 'worker_failed');
    });
  }, 15_000);

  test('serializes queued putTheme, updateSettings, and getState with ordered visibility', async () => {
    await withWorkerClient(async (worker) => {
      const opened = await worker.open(join(dir, 'queued-a.db'));

      const snapshot = makeDarkSnapshot();
      const selectedSettings: AppearanceSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: 'dark',
        darkSlot: snapshot.themeId,
        reduceTransparency: true,
      };

      const order: string[] = [];
      const putPromise = worker.putTheme(snapshot).then((result) => {
        order.push('putTheme');
        return result;
      });
      const updatePromise = worker.updateSettings(selectedSettings).then((result) => {
        order.push('updateSettings');
        return result;
      });
      const statePromise = worker.getState().then((result) => {
        order.push('getState');
        return result;
      });

      const [putResult, updateResult, stateResult] = await Promise.all([
        putPromise,
        updatePromise,
        statePromise,
      ]);

      expect(order).toEqual(['putTheme', 'updateSettings', 'getState']);
      expect(putResult).toEqual(snapshot);
      expect(updateResult).toEqual({
        settings: selectedSettings,
        themes: [snapshot],
      });
      expect(stateResult).toEqual({
        settings: selectedSettings,
        themes: [snapshot],
      });
      expect<OpenedInWorker>(opened).toEqual({
        journalMode: 'wal',
        schemaVersion: 31,
      });
    });
  }, 15_000);

  test('rejects invalid settings with a stable error code and keeps serving subsequent reads', async () => {
    await withWorkerClient(async (worker) => {
      await worker.open(join(dir, 'invalid-settings.db'));

      await expectWorkerRejection(
        worker.updateSettings({
          ...DEFAULT_APPEARANCE_SETTINGS,
          darkSlot: UNKNOWN_THEME_ID,
        }),
        'invalid_settings',
      );

      expect(await worker.getState()).toEqual({
        settings: DEFAULT_APPEARANCE_SETTINGS,
        themes: [],
      });
    });
  }, 15_000);

  test('isolates profiles across opens on the same client and preserves state on reopen', async () => {
    await withWorkerClient(async (worker) => {
      const profileAPath = join(dir, 'profile-a.db');
      const profileBPath = join(dir, 'profile-b.db');
      const snapshot = makeDarkSnapshot();
      const selectedSettings: AppearanceSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: 'dark',
        darkSlot: snapshot.themeId,
        reduceMotion: 'on',
      };

      await worker.open(profileAPath);
      await worker.putTheme(snapshot);
      await worker.updateSettings(selectedSettings);

      await worker.open(profileBPath);
      expect(await worker.getState()).toEqual({
        settings: DEFAULT_APPEARANCE_SETTINGS,
        themes: [],
      });

      await worker.open(profileAPath);
      const reopenedState = await worker.getState();
      expect(reopenedState).toEqual({
        settings: selectedSettings,
        themes: [snapshot],
      });
      expect(reopenedState.themes[0]?.tokens['--ura-bg-canvas']).toBe('#181614');
      expect(reopenedState.themes[0]?.tokens['--ura-accent-fg']).toBe('#D97757');
    });
  }, 15_000);

  test('v5 migration preserves appearance sentinels alongside durable projections', async () => {
    await withWorkerClient(async (worker) => {
      const opened = await worker.open(join(dir, 'v4-sentinel.db'));
      expect<OpenedInWorker>(opened).toEqual({ journalMode: 'wal', schemaVersion: 31 });
      const snapshot = makeDarkSnapshot();
      const selectedSettings: AppearanceSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: 'dark',
        darkSlot: snapshot.themeId,
        reduceTransparency: true,
      };
      await worker.putTheme(snapshot);
      await worker.updateSettings(selectedSettings);
      const state = await worker.getState();
      expect(state.themes).toEqual([snapshot]);
      expect(state.settings).toEqual(selectedSettings);
    });
  }, 15_000);

  test('repairs selected slots on delete, allows repeated close, and rejects later operations', async () => {
    await withWorkerClient(async (worker) => {
      await worker.open(join(dir, 'delete-and-close.db'));
      const snapshot = makeDarkSnapshot();
      const selectedSettings: AppearanceSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: 'dark',
        darkSlot: snapshot.themeId,
        reduceMotion: 'on',
        reduceTransparency: true,
      };

      await worker.putTheme(snapshot);
      await worker.updateSettings(selectedSettings);

      const expectedAfterDelete: AppearanceState = {
        settings: {
          ...selectedSettings,
          darkSlot: DEFAULT_APPEARANCE_SETTINGS.darkSlot,
        },
        themes: [],
      };
      expect(await worker.deleteTheme(snapshot.themeId)).toEqual(expectedAfterDelete);
      expect(await worker.getState()).toEqual(expectedAfterDelete);

      await worker.close();
      await worker.close();

      await expectWorkerRejection(worker.getState(), 'worker_failed');
      await expectWorkerRejection(
        worker.updateSettings(DEFAULT_APPEARANCE_SETTINGS),
        'worker_failed',
      );
      await expectWorkerRejection(worker.putTheme(snapshot), 'worker_failed');
      await expectWorkerRejection(worker.deleteTheme(snapshot.themeId), 'worker_failed');
    });
  }, 15_000);
});
