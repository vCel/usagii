import { afterEach, describe, expect, test } from 'bun:test';
import {
  BEFOREUNLOAD_DIRTY_GUARD_SCRIPT,
  createPreviewUnloadManager,
  DEFAULT_IDLE_UNLOAD_MS,
  getGlobalIdleUnloadMs,
  IDLE_UNLOAD_MANUAL_VERIFICATION_ROW,
  type PreviewUnloadPort,
  parseDirtyStateMessage,
  resetGlobalIdleUnloadMs,
  setGlobalIdleUnloadMs,
} from '../src/lib/preview-unload';

function createFakeUnloadPort() {
  const unloaded: string[] = [];
  const reloaded: Array<{ url: string; previousTabId: string; nextTabId: string }> = [];
  const switched: string[] = [];
  let nextSeq = 10;

  const port: PreviewUnloadPort = {
    async unloadTab(tabId) {
      unloaded.push(tabId);
    },
    async reloadUnloadedTab(url, previousTabId) {
      const nextTabId = `preview-${nextSeq++}`;
      reloaded.push({ url, previousTabId, nextTabId });
      return nextTabId;
    },
    async switchTab(tabId) {
      switched.push(tabId);
    },
  };

  return { port, unloaded, reloaded, switched };
}

describe('S11.34 idle unload and beforeunload dirty-form guard', () => {
  afterEach(() => {
    resetGlobalIdleUnloadMs();
  });

  test('uses ONE global configurable idle window defaulting to 4 hours', () => {
    expect(DEFAULT_IDLE_UNLOAD_MS).toBe(4 * 60 * 60 * 1000);
    expect(getGlobalIdleUnloadMs()).toBe(DEFAULT_IDLE_UNLOAD_MS);

    expect(setGlobalIdleUnloadMs(60_000)).toBe(60_000);
    expect(getGlobalIdleUnloadMs()).toBe(60_000);

    for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => setGlobalIdleUnloadMs(invalid)).toThrow();
      expect(getGlobalIdleUnloadMs()).toBe(60_000);
    }

    resetGlobalIdleUnloadMs();
    expect(getGlobalIdleUnloadMs()).toBe(DEFAULT_IDLE_UNLOAD_MS);
  });

  test('hidden tabs below the idle limit are kept alive and not destroyed', async () => {
    let nowMs = 1_000;
    const fake = createFakeUnloadPort();
    const manager = createPreviewUnloadManager({
      port: fake.port,
      now: () => nowMs,
    });

    manager.registerTab({
      tabId: 'preview-0',
      url: 'https://example.test/0',
      title: 'Zero',
      active: true,
    });
    manager.registerTab({
      tabId: 'preview-1',
      url: 'https://example.test/1',
      title: 'One',
      active: false,
    });

    nowMs += DEFAULT_IDLE_UNLOAD_MS - 1;
    const evicted = await manager.sweepIdleTabs();
    expect(evicted).toEqual([]);
    expect(fake.unloaded).toEqual([]);
    expect(manager.getTabState('preview-1')).toMatchObject({
      hidden: true,
      unloaded: false,
      dirty: false,
    });

    const activatedId = await manager.onTabActivated('preview-1');
    expect(activatedId).toBe('preview-1');
    expect(fake.switched).toEqual(['preview-1']);
    expect(fake.reloaded).toEqual([]);
  });

  test('unloads an inactive tab past the configurable idle window and reloads it on selection', async () => {
    let nowMs = 10_000;
    setGlobalIdleUnloadMs(30_000);
    const fake = createFakeUnloadPort();
    const manager = createPreviewUnloadManager({
      port: fake.port,
      now: () => nowMs,
    });

    manager.registerTab({
      tabId: 'preview-0',
      url: 'https://example.test/0',
      title: 'Zero',
      active: true,
    });
    manager.registerTab({
      tabId: 'preview-1',
      url: 'https://example.test/1',
      title: 'One',
      active: false,
    });

    nowMs += 30_001;
    const evicted = await manager.sweepIdleTabs();
    expect(evicted).toEqual(['preview-1']);
    expect(fake.unloaded).toEqual(['preview-1']);
    expect(manager.getTabState('preview-0')?.unloaded).toBe(false);
    expect(manager.getTabState('preview-1')).toMatchObject({
      url: 'https://example.test/1',
      title: 'One',
      unloaded: true,
    });

    const reloadedId = await manager.onTabActivated('preview-1');
    expect(reloadedId).toBe('preview-10');
    expect(fake.reloaded).toEqual([
      { url: 'https://example.test/1', previousTabId: 'preview-1', nextTabId: 'preview-10' },
    ]);
    expect(manager.getTabState('preview-1')).toBeNull();
    expect(manager.getTabState('preview-10')).toMatchObject({
      tabId: 'preview-10',
      url: 'https://example.test/1',
      title: 'One',
      active: true,
      hidden: false,
      unloaded: false,
      lastActiveAt: nowMs,
    });
  });

  test('injected beforeunload dirty flag prevents unloading a tab with unsaved edits', async () => {
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).toContain('window.top !== window');
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).toContain('beforeunload');
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).toContain('chrome.webview');
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).not.toContain('eval(');
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).not.toContain('fetch(');
    expect(BEFOREUNLOAD_DIRTY_GUARD_SCRIPT).not.toContain('XMLHttpRequest');

    expect(parseDirtyStateMessage({ kind: 'dirty_state', dirty: true })).toEqual({
      kind: 'dirty_state',
      dirty: true,
    });
    expect(parseDirtyStateMessage({ kind: 'dirty_state', dirty: false })).toEqual({
      kind: 'dirty_state',
      dirty: false,
    });
    for (const bad of [
      null,
      [],
      'dirty',
      { kind: 'dirty_state', dirty: 'yes' },
      { kind: 'other', dirty: true },
      { kind: 'dirty_state', dirty: true, extra: 1 },
    ]) {
      expect(parseDirtyStateMessage(bad)).toBeNull();
    }

    let nowMs = 50_000;
    const fake = createFakeUnloadPort();
    const manager = createPreviewUnloadManager({
      port: fake.port,
      now: () => nowMs,
    });

    manager.registerTab({
      tabId: 'preview-0',
      url: 'https://example.test/0',
      title: 'Zero',
      active: true,
    });
    manager.registerTab({
      tabId: 'preview-1',
      url: 'https://example.test/form',
      title: 'Form',
      active: false,
    });

    expect(manager.handleDirtyGuardMessage('preview-1', { kind: 'dirty_state', dirty: true })).toBe(
      true,
    );
    expect(manager.handleDirtyGuardMessage('preview-1', { kind: 'other' })).toBe(false);

    nowMs += DEFAULT_IDLE_UNLOAD_MS * 3;
    expect(await manager.sweepIdleTabs()).toEqual([]);
    expect(fake.unloaded).toEqual([]);
    expect(manager.getTabState('preview-1')).toMatchObject({ dirty: true, unloaded: false });

    manager.handleDirtyGuardMessage('preview-1', { kind: 'dirty_state', dirty: false });
    expect(await manager.sweepIdleTabs()).toEqual(['preview-1']);
    expect(fake.unloaded).toEqual(['preview-1']);
  });

  test('updates metadata, removes closed tabs, and stops polling cleanly on dispose', async () => {
    const nowMs = 1_000;
    const fake = createFakeUnloadPort();
    const manager = createPreviewUnloadManager({
      port: fake.port,
      now: () => nowMs,
    });

    manager.registerTab({
      tabId: 'preview-0',
      url: 'https://example.test/0',
      title: 'Zero',
      active: true,
    });
    manager.registerTab({
      tabId: 'preview-1',
      url: 'https://example.test/1',
      title: 'One',
      active: false,
    });
    manager.updateTabMeta('preview-1', { url: 'https://example.test/1b', title: 'Updated' });
    expect(manager.getTabState('preview-1')).toMatchObject({
      url: 'https://example.test/1b',
      title: 'Updated',
    });

    manager.startPolling(60_000);
    expect(manager.listStates()).toHaveLength(2);
    manager.removeTab('preview-1');
    expect(manager.listStates()).toHaveLength(1);

    manager.dispose();
    expect(manager.listStates()).toEqual([]);
    expect(await manager.sweepIdleTabs()).toEqual([]);
    expect(await manager.onTabActivated('preview-0')).toBeNull();
  });

  test('defines the R11 idle unload manual verification row without marking it passing', () => {
    expect(IDLE_UNLOAD_MANUAL_VERIFICATION_ROW.id).toBe('R11-idle-unload');
    expect(IDLE_UNLOAD_MANUAL_VERIFICATION_ROW.requirement).toBe('R11');
    expect(IDLE_UNLOAD_MANUAL_VERIFICATION_ROW.steps.length).toBeGreaterThanOrEqual(3);
    expect(IDLE_UNLOAD_MANUAL_VERIFICATION_ROW.status).toBe('pending');
    expect(IDLE_UNLOAD_MANUAL_VERIFICATION_ROW.status).not.toBe('passed');
  });
});
