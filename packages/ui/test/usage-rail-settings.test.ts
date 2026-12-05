import { describe, expect, test } from 'bun:test';
import type { UsageRailSettings } from '@usagii/shared';
import {
  createUsageRailSettings,
  type UsageRailSettingsIpcPort,
} from '../src/lib/usage-rail-settings';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

function fakeIpc(initial: UsageRailSettings, isDefault = false) {
  let stored = initial;
  const writes: UsageRailSettings[] = [];
  let failGets = 0;
  let failSets = 0;
  const port: UsageRailSettingsIpcPort = {
    async getUsageRailSettings() {
      if (failGets > 0) {
        failGets -= 1;
        throw new Error('engine down');
      }
      return { settings: stored, isDefault };
    },
    async setUsageRailSettings(settings) {
      if (failSets > 0) {
        failSets -= 1;
        throw new Error('write failed');
      }
      writes.push(settings);
      stored = settings;
      return { settings, isDefault: false };
    },
  };
  return {
    port,
    writes,
    failNextGets: (n: number) => {
      failGets = n;
    },
    failNextSets: (n: number) => {
      failSets = n;
    },
    stored: () => stored,
  };
}

describe('createUsageRailSettings', () => {
  test('without IPC keeps preferences in memory and is hydrated immediately', () => {
    const store = createUsageRailSettings();
    expect(store.hydrated()).toBe(true);
    expect(store.settings()).toEqual({ version: 1, order: [], hidden: [] });
    expect(store.setHidden('claude', true)).toBe('saved');
    expect(store.setOrder(['gemini', 'claude'])).toBe('saved');
    expect(store.settings()).toEqual({
      version: 1,
      order: ['gemini', 'claude'],
      hidden: ['claude'],
    });
  });

  test('loads from the engine and writes order/visibility, keeping stale ids', async () => {
    const ipc = fakeIpc({ version: 1, order: ['stale', 'a'], hidden: ['stale-hidden'] });
    const store = createUsageRailSettings(ipc.port);
    expect(store.hydrated()).toBe(false);
    await flush();
    expect(store.hydrated()).toBe(true);
    expect(store.settings().order).toEqual(['stale', 'a']);

    expect(store.setOrder(['b', 'a'])).toBe('saved');
    expect(store.setHidden('a', true)).toBe('saved');
    await flush();
    expect(ipc.stored()).toEqual({
      version: 1,
      order: ['b', 'a', 'stale'],
      hidden: ['stale-hidden', 'a'],
    });
    expect(ipc.writes).toHaveLength(2);
  });

  test('refuses writes until hydrated and retries the load with bounded backoff', async () => {
    const ipc = fakeIpc({ version: 1, order: ['x'], hidden: [] });
    ipc.failNextGets(5);
    const scheduled: Array<() => void> = [];
    const store = createUsageRailSettings(ipc.port, {
      retryDelaysMs: [10, 20],
      schedule: (fn) => scheduled.push(fn),
    });
    await flush();
    expect(store.hydrated()).toBe(false);
    expect(store.lastError()).toBe('sync_failed');
    expect(store.setHidden('x', true)).toBe('not_ready');
    expect(ipc.writes).toHaveLength(0);

    // Three attempts total, then the round stops.
    scheduled.shift()?.();
    await flush();
    scheduled.shift()?.();
    await flush();
    expect(scheduled).toHaveLength(0);
    expect(store.hydrated()).toBe(false);
  });

  test('a failed write sets write_failed and reloads the engine copy', async () => {
    const ipc = fakeIpc({ version: 1, order: ['a', 'b'], hidden: [] });
    const store = createUsageRailSettings(ipc.port);
    await flush();
    ipc.failNextSets(1);
    expect(store.setOrder(['b', 'a'])).toBe('saved');
    expect(store.settings().order).toEqual(['b', 'a']);
    await flush();
    expect(store.lastError()).toBe('write_failed');
    expect(store.settings().order).toEqual(['a', 'b']);
  });

  test('rejects invalid ids without writing', async () => {
    const ipc = fakeIpc({ version: 1, order: [], hidden: [] });
    const store = createUsageRailSettings(ipc.port);
    await flush();
    expect(store.setHidden('   ', true)).toBe('invalid');
    expect(store.setOrder([''])).toBe('invalid');
    await flush();
    expect(ipc.writes).toHaveLength(0);
  });
});
