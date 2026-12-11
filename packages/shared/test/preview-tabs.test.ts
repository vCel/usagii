// The v1 fixture pins the shared API: PreviewTabSnapshotSchema / PreviewTabSnapshot,
// PreviewTabEventSchema / PreviewTabEvent, PersistedPreviewTabsSchema / PersistedPreviewTabs.
import { describe, expect, test } from 'bun:test';
import {
  decodeMessage,
  encodeMessage,
  MESSAGE_TYPES,
  PROTOCOL_VERSION,
  ProtocolError,
} from '../src/index';
import {
  BROWSER_TABS_MESSAGE_TYPES,
  type BrowserTabsRestorePlan,
  BrowserTabsRestorePlanSchema,
  DEFAULT_BLANK_TAB_URL,
  type PersistedBrowserTabRecord,
  PersistedBrowserTabRecordSchema,
  type PersistedPreviewTabs,
  PersistedPreviewTabsSchema,
  type PreviewTabEvent,
  PreviewTabEventSchema,
  type PreviewTabSnapshot,
  PreviewTabSnapshotSchema,
  planLazyTabRestore,
  type RestoredBrowserTab,
  RestoredBrowserTabSchema,
} from '../src/preview-tabs';

interface Fixture {
  protocolVersion: number;
  snapshot: PreviewTabSnapshot;
  events: PreviewTabEvent[];
  persisted: PersistedPreviewTabs;
}

const fixture = (await Bun.file(
  new URL('../fixtures/preview-tabs-v1.json', import.meta.url),
).json()) as unknown as Fixture;
const { snapshot, events, persisted } = fixture;

describe('preview tabs v1', () => {
  test('preserves the compatibility fixture through validated JSON round trips', () => {
    expect(fixture.protocolVersion).toBe(1);

    const tab: PreviewTabSnapshot = PreviewTabSnapshotSchema.parse(snapshot);
    expect(PreviewTabSnapshotSchema.parse(JSON.parse(JSON.stringify(tab)))).toEqual(snapshot);

    expect(events.map(({ kind }) => kind)).toEqual([
      'started',
      'committed',
      'completed',
      'failed',
      'url_changed',
      'title_changed',
      'favicon_changed',
      'history_changed',
    ]);
    for (const payload of events) {
      const event: PreviewTabEvent = PreviewTabEventSchema.parse(payload);
      expect(PreviewTabEventSchema.parse(JSON.parse(JSON.stringify(event)))).toEqual(payload);
    }

    const state: PersistedPreviewTabs = PersistedPreviewTabsSchema.parse(persisted);
    expect(PersistedPreviewTabsSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(persisted);
  });

  test('requires preview tab IDs in snapshots and events', () => {
    for (const tabId of ['main', 'preview-', 'preview--1', 'preview-1a', 'xpreview-1', 1]) {
      expect(PreviewTabSnapshotSchema.safeParse({ ...snapshot, tabId }).success).toBe(false);
      expect(PreviewTabEventSchema.safeParse({ ...events[0], tabId }).success).toBe(false);
    }
  });

  test('rejects malformed, wrongly typed, and extra snapshot fields', () => {
    const { generation, ...withoutGeneration } = snapshot;
    for (const input of [
      null,
      [],
      withoutGeneration,
      { ...snapshot, generation: String(generation) },
      { ...snapshot, label: false },
      { ...snapshot, url: 42 },
      { ...snapshot, title: [] },
      { ...snapshot, faviconUrl: true },
      { ...snapshot, loading: 'false' },
      { ...snapshot, canGoBack: 1 },
      { ...snapshot, canGoForward: 'false' },
      { ...snapshot, extra: true },
    ]) {
      expect(PreviewTabSnapshotSchema.safeParse(input).success).toBe(false);
    }
  });

  test('rejects malformed, wrongly typed, and extra event fields', () => {
    const started = { tabId: snapshot.tabId, navigationGeneration: 3, kind: 'started' };
    for (const input of [
      null,
      [],
      { tabId: started.tabId, kind: started.kind },
      { ...started, kind: 'stopped' },
      { ...started, navigationGeneration: '3' },
      { ...started, kind: 'url_changed', url: false },
      { ...started, kind: 'title_changed', title: [] },
      { ...started, kind: 'favicon_changed', faviconUrl: false },
      { ...started, kind: 'history_changed', canGoBack: 'true', canGoForward: false },
      { ...started, kind: 'history_changed', canGoBack: true, canGoForward: 0 },
      { ...started, kind: 'failed', errorCode: {} },
      { ...started, extra: true },
    ]) {
      expect(PreviewTabEventSchema.safeParse(input).success).toBe(false);
    }
  });

  test('requires an integer failureKind only on process_failed events', () => {
    const base = { tabId: snapshot.tabId, navigationGeneration: 3 };
    const crash = { ...base, kind: 'process_failed' } as const;
    for (const failureKind of [0, 2, 99]) {
      const payload = { ...crash, failureKind };
      expect(PreviewTabEventSchema.parse(JSON.parse(JSON.stringify(payload)))).toEqual(payload);
    }
    for (const input of [
      crash,
      ...[null, '2', 1.5, Infinity, NaN].map((failureKind) => ({ ...crash, failureKind })),
      { ...crash, failureKind: 2, errorCode: 'unexpected' },
      { ...base, kind: 'completed', failureKind: 2 },
    ]) {
      expect(PreviewTabEventSchema.safeParse(input).success).toBe(false);
    }
  });

  test('rejects malformed persistence objects and tab entries', () => {
    const [tab] = persisted.tabs;
    for (const input of [
      null,
      [],
      { tabs: persisted.tabs },
      { ...persisted, activeIndex: '1' },
      { ...persisted, tabs: {} },
      { ...persisted, extra: true },
      { ...persisted, tabs: [null] },
      { ...persisted, tabs: [{ ...tab, url: 1 }] },
      { ...persisted, tabs: [{ ...tab, title: false }] },
      { ...persisted, tabs: [{ ...tab, order: '0' }] },
      { ...persisted, tabs: [{ ...tab, extra: true }] },
    ]) {
      expect(PersistedPreviewTabsSchema.safeParse(input).success).toBe(false);
    }
  });

  test('rejects secret-bearing fields before serialization', () => {
    for (const field of ['apiKey', 'accessToken', 'cookies', 'authorization', 'password']) {
      const secret = { [field]: 'test-secret' };
      expect(() =>
        JSON.stringify(PreviewTabSnapshotSchema.parse({ ...snapshot, ...secret })),
      ).toThrow();
      expect(() =>
        JSON.stringify(PreviewTabEventSchema.parse({ ...events[0], ...secret })),
      ).toThrow();
      expect(() =>
        JSON.stringify(PersistedPreviewTabsSchema.parse({ ...persisted, ...secret })),
      ).toThrow();
      expect(() =>
        JSON.stringify(
          PersistedPreviewTabsSchema.parse({
            ...persisted,
            tabs: persisted.tabs.map((tab) => ({ ...tab, ...secret })),
          }),
        ),
      ).toThrow();
    }
  });
});

describe('preview tab lifecycle events', () => {
  const { lifecycleEvents } = fixture as unknown as { lifecycleEvents: PreviewTabEvent[] };
  const [opened, closed] = lifecycleEvents as unknown as [
    Record<string, unknown> & { tab: PreviewTabSnapshot },
    Record<string, unknown>,
  ];

  test('round-trips the tab_opened and tab_closed fixture entries', () => {
    expect(lifecycleEvents.map(({ kind }) => kind)).toEqual(['tab_opened', 'tab_closed']);
    for (const payload of lifecycleEvents) {
      const event: PreviewTabEvent = PreviewTabEventSchema.parse(payload);
      expect(PreviewTabEventSchema.parse(JSON.parse(JSON.stringify(event)))).toEqual(payload);
    }
    const { openerTabId, ...withoutOpener } = opened;
    expect(openerTabId).toBe('preview-12');
    expect(PreviewTabEventSchema.safeParse(withoutOpener).success).toBe(true);
  });

  test('rejects malformed lifecycle payloads and lifecycle fields on other kinds', () => {
    const { tab, ...openedWithoutTab } = opened;
    const started = { tabId: 'preview-12', navigationGeneration: 3, kind: 'started' };
    for (const input of [
      openedWithoutTab,
      { ...opened, tab: { ...tab, extra: true } },
      { ...opened, tab: { ...tab, tabId: 'main' } },
      { ...opened, openerTabId: 'main' },
      { ...opened, openerTabId: 7 },
      { ...opened, extra: true },
      { ...closed, tab },
      { ...closed, openerTabId: 'preview-12' },
      { ...closed, extra: true },
      { ...closed, tabId: 'main' },
      { ...started, tab },
      { ...started, openerTabId: 'preview-12' },
      { ...started, kind: 'title_changed', title: 'x', tab },
    ]) {
      expect(PreviewTabEventSchema.safeParse(input).success).toBe(false);
    }
  });
});

describe('S11.33 browser tab persistence and lazy restore', () => {
  test('plans lazy restore sorted by order with only the active tab eager', () => {
    expect(DEFAULT_BLANK_TAB_URL).toBe('about:blank');

    const record: PersistedBrowserTabRecord = PersistedBrowserTabRecordSchema.parse({
      url: 'https://example.test/docs',
      title: 'Docs',
      order: 0,
      active: true,
    });
    expect(record.active).toBe(true);

    const plan: BrowserTabsRestorePlan = planLazyTabRestore({
      tabs: [
        { url: 'https://example.test/second', title: 'Second', order: 1 },
        { url: 'https://example.test/first', title: 'First', order: 0 },
        { url: 'https://example.test/third', title: 'Third', order: 2 },
      ],
      activeIndex: 0,
    });

    expect(BrowserTabsRestorePlanSchema.parse(plan)).toEqual(plan);
    expect(plan.fallbackUsed).toBe(false);
    expect(plan.activeIndex).toBe(1);
    const tabs: RestoredBrowserTab[] = plan.tabs.map((tab) => RestoredBrowserTabSchema.parse(tab));
    expect(tabs).toEqual([
      {
        url: 'https://example.test/first',
        title: 'First',
        order: 0,
        active: false,
        loadMode: 'lazy',
      },
      {
        url: 'https://example.test/second',
        title: 'Second',
        order: 1,
        active: true,
        loadMode: 'eager',
      },
      {
        url: 'https://example.test/third',
        title: 'Third',
        order: 2,
        active: false,
        loadMode: 'lazy',
      },
    ]);
  });

  test('fails closed to a single blank eager tab on corrupt or partial state', () => {
    const expectedFallback: BrowserTabsRestorePlan = {
      tabs: [
        {
          url: 'about:blank',
          title: '',
          order: 0,
          active: true,
          loadMode: 'eager',
        },
      ],
      activeIndex: 0,
      fallbackUsed: true,
    };

    for (const corrupt of [
      null,
      undefined,
      'corrupt-string',
      42,
      {},
      { tabs: [], activeIndex: 0 },
      { tabs: [{ url: 'https://example.test/', title: 'Ok', order: 0 }], activeIndex: 1 },
      { tabs: [{ url: 'https://example.test/', order: 0 }], activeIndex: 0 },
      {
        tabs: [{ url: 'https://example.test/', title: 'Ok', order: 0, extra: true }],
        activeIndex: 0,
      },
      { tabs: [{ url: 'https://example.test/', title: 'Ok', order: 0, active: false }] },
    ]) {
      expect(planLazyTabRestore(corrupt)).toEqual(expectedFallback);
    }
  });

  test('declares strict browser tab persistence protocol messages and rejects secret fields', () => {
    expect(BROWSER_TABS_MESSAGE_TYPES).toEqual([
      'browser.tabs.load',
      'browser.tabs.save',
      'browser.tabs.state',
    ]);
    for (const typeName of BROWSER_TABS_MESSAGE_TYPES) {
      expect<readonly string[]>(MESSAGE_TYPES).toContain(typeName);
    }

    const frames = [
      {
        v: PROTOCOL_VERSION,
        id: 'bt-1',
        type: 'browser.tabs.load',
        payload: { projectId: 'proj-1' },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'bt-2',
        type: 'browser.tabs.save',
        payload: {
          projectId: 'proj-1',
          state: {
            tabs: [{ url: 'https://example.test/', title: 'Home', order: 0 }],
            activeIndex: 0,
          },
        },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'bt-3',
        type: 'browser.tabs.state',
        payload: {
          projectId: 'proj-1',
          tabs: [
            {
              url: 'https://example.test/',
              title: 'Home',
              order: 0,
              active: true,
              loadMode: 'eager',
            },
          ],
          activeIndex: 0,
          fallbackUsed: false,
        },
      },
    ] as const;

    for (const frame of frames) {
      const decoded = decodeMessage(frame);
      expect(decodeMessage(encodeMessage(decoded))).toEqual(decoded);
    }

    for (const secretField of ['apiKey', 'token', 'password', 'cookies', 'authorization']) {
      expect(() =>
        decodeMessage({
          v: PROTOCOL_VERSION,
          id: 'bt-bad',
          type: 'browser.tabs.save',
          payload: {
            projectId: 'proj-1',
            state: persisted,
            [secretField]: 'should-never-pass',
          },
        }),
      ).toThrow(ProtocolError);
    }
  });
});
