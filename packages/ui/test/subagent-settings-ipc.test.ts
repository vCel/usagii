import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  type SubagentOrchestrationSettings,
} from '@usagii/shared';
import { createRoot } from 'solid-js';
import { createSubagentSettings, type SubagentSettingsIpcPort } from '../src/lib/subagent-settings';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe('UI subagent settings over IPC + one-time localStorage import (R11, AC6)', () => {
  test('imports legacy localStorage once when SQLite returns isDefault=true', async () => {
    const legacy = {
      enabled: true,
      maxConcurrency: 4,
      profiles: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles.map((p) =>
        p.id === 'explore' ? { ...p, harnessId: 'opencode' } : p,
      ),
    };
    const storage = createMemoryStorage({
      'usagii.subagents.settings.v1': JSON.stringify(legacy),
    });

    let remoteState: SubagentOrchestrationSettings = DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS;
    let isDefault = true;
    const setCalls: SubagentOrchestrationSettings[] = [];
    const ipc: SubagentSettingsIpcPort = {
      getSubagentSettings: async () => ({ settings: remoteState, isDefault }),
      setSubagentSettings: async (next) => {
        setCalls.push(next);
        remoteState = next;
        isDefault = false;
        return { settings: remoteState, isDefault: false };
      },
    };

    await createRoot(async (dispose) => {
      try {
        const store = createSubagentSettings(storage, ipc);
        const synced = await store.syncFromEngine();
        expect(synced.enableSubagents).toBe(true);
        expect(synced.maxConcurrency).toBe(4);
        expect(setCalls).toHaveLength(1);
        expect(storage.map.get('usagii.subagents.settings.v1.migrated')).toBe('1');
        expect(storage.map.has('usagii.subagents.settings.v1')).toBe(false);

        // Subsequent mutations persist over IPC.
        expect(store.setMaxConcurrency(3)).toBe('saved');
        await Bun.sleep(10);
        expect(remoteState.maxConcurrency).toBe(3);
      } finally {
        dispose();
      }
    });
  });

  test("legacy localStorage import maps a 'direct-api' explore harness to 'inherit'", async () => {
    const legacyPayload = {
      enabled: true,
      maxConcurrency: 2,
      profiles: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles.map((p) =>
        p.id === 'explore' ? { ...p, harnessId: 'direct-api' } : p,
      ),
    };
    const storage = createMemoryStorage({
      'usagii.subagents.settings.v1': JSON.stringify(legacyPayload),
    });
    const setCalls: SubagentOrchestrationSettings[] = [];
    const ipc: SubagentSettingsIpcPort = {
      getSubagentSettings: async () => ({
        settings: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
        isDefault: true,
      }),
      setSubagentSettings: async (next) => {
        setCalls.push(next);
        return { settings: next, isDefault: false };
      },
    };

    await createRoot(async (dispose) => {
      try {
        const store = createSubagentSettings(storage, ipc);
        const synced = await store.syncFromEngine();
        expect(setCalls).toHaveLength(1);
        expect(setCalls[0]?.profiles.find((p) => p.id === 'explore')?.harnessId).toBe('inherit');
        expect(JSON.stringify(setCalls[0])).not.toContain('direct-api');
        expect(synced.profiles.find((p) => p.id === 'explore')?.harnessId).toBe('inherit');
      } finally {
        dispose();
      }
    });
  });

  test('does not overwrite SQLite with localStorage when SQLite already has saved settings', async () => {
    const legacy = {
      enabled: false,
      maxConcurrency: 2,
      profiles: [...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles],
    };
    const sqlSaved: SubagentOrchestrationSettings = {
      enableSubagents: true,
      maxConcurrency: 3,
      profiles: [...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles],
    };
    const storage = createMemoryStorage({
      'usagii.subagents.settings.v1': JSON.stringify(legacy),
    });

    let setCount = 0;
    const ipc: SubagentSettingsIpcPort = {
      getSubagentSettings: async () => ({ settings: sqlSaved, isDefault: false }),
      setSubagentSettings: async (next) => {
        setCount += 1;
        return { settings: next, isDefault: false };
      },
    };

    await createRoot(async (dispose) => {
      try {
        const store = createSubagentSettings(storage, ipc);
        const synced = await store.syncFromEngine();
        expect(synced.enableSubagents).toBe(true);
        expect(synced.maxConcurrency).toBe(3);
        expect(setCount).toBe(0);
      } finally {
        dispose();
      }
    });
  });

  test('maps a pre-`enabled` legacy payload (allowSwarm) instead of dropping it', async () => {
    const oldPayload = {
      allowSwarm: true,
      maxConcurrency: 9,
      profiles: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles.map((p) =>
        p.id === 'verify' ? { ...p, modelId: 'legacy-verify-model' } : p,
      ),
    };
    const storage = createMemoryStorage({
      'usagii.subagents.settings.v1': JSON.stringify(oldPayload),
    });
    const setCalls: SubagentOrchestrationSettings[] = [];
    const ipc: SubagentSettingsIpcPort = {
      getSubagentSettings: async () => ({
        settings: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
        isDefault: true,
      }),
      setSubagentSettings: async (next) => {
        setCalls.push(next);
        return { settings: next, isDefault: false };
      },
    };

    await createRoot(async (dispose) => {
      try {
        const store = createSubagentSettings(storage, ipc);
        const synced = await store.syncFromEngine();
        expect(setCalls).toHaveLength(1);
        expect(setCalls[0]).not.toHaveProperty('allowSwarm');
        // allowSwarm is dropped; a payload without an explicit switch takes the default (on).
        expect(synced.enableSubagents).toBe(true);
        expect(synced.maxConcurrency).toBe(4);
        expect(synced.profiles.find((p) => p.id === 'verify')?.modelId).toBe('legacy-verify-model');
      } finally {
        dispose();
      }
    });
  });

  test.each([{ enabled: false }, { enableSubagents: false, enabled: true }])(
    'imports an explicit master switch-off from %j',
    async (switches) => {
      const storage = createMemoryStorage({
        'usagii.subagents.settings.v1': JSON.stringify({
          ...switches,
          maxConcurrency: 2,
          profiles: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles,
        }),
      });
      const setCalls: SubagentOrchestrationSettings[] = [];
      const ipc: SubagentSettingsIpcPort = {
        getSubagentSettings: async () => ({
          settings: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
          isDefault: true,
        }),
        setSubagentSettings: async (next) => {
          setCalls.push(next);
          return { settings: next, isDefault: false };
        },
      };

      await createRoot(async (dispose) => {
        try {
          const store = createSubagentSettings(storage, ipc);
          const synced = await store.syncFromEngine();

          expect(setCalls).toHaveLength(1);
          expect(setCalls[0]).toMatchObject({ enableSubagents: false, maxConcurrency: 2 });
          expect(setCalls[0]).not.toHaveProperty('enabled');
          expect(synced.enableSubagents).toBe(false);
        } finally {
          dispose();
        }
      });
    },
  );

  test('without IPC, loads a legacy payload with a clamped cap and the default enabled=true', () => {
    const storage = createMemoryStorage({
      'usagii.subagents.settings.v1': JSON.stringify({
        allowSwarm: true,
        maxConcurrency: 0,
        profiles: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles,
      }),
    });
    createRoot((dispose) => {
      const store = createSubagentSettings(storage);
      expect(store.settings().enableSubagents).toBe(true);
      expect(store.settings().maxConcurrency).toBe(1);
      expect(store.settings()).not.toHaveProperty('allowSwarm');
      dispose();
    });
  });

  test('defaults to enabled=true and maxConcurrency=4; setMaxConcurrency clamps to 1..4', () => {
    const storage = createMemoryStorage();
    createRoot((dispose) => {
      const store = createSubagentSettings(storage);
      expect(store.settings().enableSubagents).toBe(true);
      expect(store.settings().maxConcurrency).toBe(4);
      expect(store.setEnabled(false)).toBe('saved');
      expect(store.settings().enableSubagents).toBe(false);
      expect(store.setEnabled(true)).toBe('saved');
      expect(store.settings().enableSubagents).toBe(true);
      expect(store.setMaxConcurrency(0)).toBe('saved');
      expect(store.settings().maxConcurrency).toBe(1);
      expect(store.setMaxConcurrency(7)).toBe('saved');
      expect(store.settings().maxConcurrency).toBe(4);
      const reloaded = createSubagentSettings(storage);
      expect(reloaded.settings().enableSubagents).toBe(true);
      expect(reloaded.settings().maxConcurrency).toBe(4);
      dispose();
    });
  });

  test('updateProfile switches one profile off and back on (absent = on)', () => {
    const storage = createMemoryStorage();
    createRoot((dispose) => {
      const store = createSubagentSettings(storage);
      expect(store.updateProfile('review', { enabled: false })).toBe('saved');
      expect(store.settings().profiles.find((p) => p.id === 'review')?.enabled).toBe(false);
      expect(store.settings().profiles.find((p) => p.id === 'explore')?.enabled).toBeUndefined();
      const reloaded = createSubagentSettings(storage);
      expect(reloaded.settings().profiles.find((p) => p.id === 'review')?.enabled).toBe(false);
      expect(store.updateProfile('review', { enabled: undefined })).toBe('saved');
      const stored = JSON.parse(storage.getItem('usagii.subagents.settings.v1') ?? '{}') as {
        profiles: Array<Record<string, unknown>>;
      };
      expect(stored.profiles.find((p) => p.id === 'review')).not.toHaveProperty('enabled');
      dispose();
    });
  });
});

describe('UI subagent settings hydration gate, bounded retry, and write-failure resync', () => {
  const sqlSaved: SubagentOrchestrationSettings = {
    enableSubagents: true,
    maxConcurrency: 4,
    profiles: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles.map((p) =>
      p.id === 'review' ? { ...p, modelId: 'custom-review-model' } : p,
    ),
  };

  function manualTimers() {
    const queue: Array<{ readonly fn: () => void; readonly ms: number }> = [];
    return {
      queue,
      schedule: (fn: () => void, ms: number) => {
        queue.push({ fn, ms });
      },
      runAll: () => {
        for (const t of queue.splice(0)) t.fn();
      },
    };
  }

  const flush = () => Bun.sleep(5);

  test('does not persist defaults over SQLite while unhydrated, then retries sync with backoff', async () => {
    let getCalls = 0;
    let failGets = 2;
    const setCalls: SubagentOrchestrationSettings[] = [];
    const ipc: SubagentSettingsIpcPort = {
      getSubagentSettings: async () => {
        getCalls += 1;
        if (failGets > 0) {
          failGets -= 1;
          throw new Error('engine not ready');
        }
        return { settings: sqlSaved, isDefault: false };
      },
      setSubagentSettings: async (next) => {
        setCalls.push(next);
        return { settings: next, isDefault: false };
      },
    };
    const timers = manualTimers();

    await createRoot(async (dispose) => {
      try {
        const store = createSubagentSettings(createMemoryStorage(), ipc, {
          schedule: timers.schedule,
        });
        await flush();
        expect(getCalls).toBe(1);
        expect(store.hydrated()).toBe(false);
        expect(store.lastError()).toBe('sync_failed');

        // An edit before hydration must not write defaults+edit over the real SQLite profiles.
        expect(store.setMaxConcurrency(3)).toBe('not_ready');
        expect(store.updateProfile('explore', { modelId: 'x' })).toBe('not_ready');
        await flush();
        expect(setCalls).toHaveLength(0);
        expect(store.settings().profiles.find((p) => p.id === 'explore')?.modelId).not.toBe('x');

        // Bounded backoff: one retry is queued (not one per rejected edit).
        expect(timers.queue).toHaveLength(1);
        expect(timers.queue[0]?.ms).toBeGreaterThan(0);
        timers.runAll();
        await flush();
        expect(getCalls).toBe(2);
        expect(store.hydrated()).toBe(false);
        timers.runAll();
        await flush();
        expect(getCalls).toBe(3);
        expect(store.hydrated()).toBe(true);
        expect(store.lastError()).toBeNull();
        expect(store.settings()).toEqual(sqlSaved);

        expect(store.setMaxConcurrency(3)).toBe('saved');
        await flush();
        expect(setCalls).toHaveLength(1);
        expect(setCalls[0]?.maxConcurrency).toBe(3);
        expect(setCalls[0]?.profiles.find((p) => p.id === 'review')?.modelId).toBe(
          'custom-review-model',
        );
      } finally {
        dispose();
      }
    });
  });

  test('stops after 3 sync attempts; a later edit triggers a fresh bounded re-sync', async () => {
    let getCalls = 0;
    const ipc: SubagentSettingsIpcPort = {
      getSubagentSettings: async () => {
        getCalls += 1;
        throw new Error('engine down');
      },
      setSubagentSettings: async () => {
        throw new Error('must not be called');
      },
    };
    const timers = manualTimers();

    await createRoot(async (dispose) => {
      try {
        const store = createSubagentSettings(createMemoryStorage(), ipc, {
          schedule: timers.schedule,
        });
        for (let i = 0; i < 5; i += 1) {
          await flush();
          timers.runAll();
        }
        await flush();
        expect(getCalls).toBe(3);
        expect(timers.queue).toHaveLength(0);
        expect(store.hydrated()).toBe(false);
        expect(store.lastError()).toBe('sync_failed');

        expect(store.setEnabled(true)).toBe('not_ready');
        await flush();
        expect(getCalls).toBe(4);
      } finally {
        dispose();
      }
    });
  });

  test('a failed background write re-syncs from the engine instead of keeping optimistic state', async () => {
    let getCalls = 0;
    const ipc: SubagentSettingsIpcPort = {
      getSubagentSettings: async () => {
        getCalls += 1;
        return { settings: sqlSaved, isDefault: false };
      },
      setSubagentSettings: async () => {
        throw new Error('sqlite busy');
      },
    };

    await createRoot(async (dispose) => {
      try {
        const store = createSubagentSettings(createMemoryStorage(), ipc, {
          schedule: () => {},
        });
        await store.syncFromEngine();
        expect(store.hydrated()).toBe(true);
        const callsAfterHydrate = getCalls;

        expect(store.setMaxConcurrency(2)).toBe('saved');
        expect(store.settings().maxConcurrency).toBe(2); // optimistic
        await flush();
        expect(getCalls).toBeGreaterThan(callsAfterHydrate);
        expect(store.settings().maxConcurrency).toBe(4); // reconciled with SQLite
        expect(store.lastError()).toBe('write_failed');
      } finally {
        dispose();
      }
    });
  });
});
