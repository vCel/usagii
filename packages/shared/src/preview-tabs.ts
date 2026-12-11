import { z } from 'zod';

const previewTabId = z.string().regex(/^preview-\d+$/);
const generation = z.int().nonnegative();
const faviconUrl = z.string().nullable();
const historyFields = {
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
};

export const PreviewTabSnapshotSchema = z.strictObject({
  tabId: previewTabId,
  label: previewTabId,
  url: z.string(),
  title: z.string(),
  faviconUrl,
  loading: z.boolean(),
  generation,
  ...historyFields,
});
export type PreviewTabSnapshot = z.infer<typeof PreviewTabSnapshotSchema>;

const eventFields = {
  tabId: previewTabId,
  navigationGeneration: generation,
};

export const PreviewTabEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...eventFields, kind: z.literal('started') }),
  z.strictObject({ ...eventFields, kind: z.literal('committed'), url: z.string() }),
  z.strictObject({ ...eventFields, kind: z.literal('completed') }),
  z.strictObject({ ...eventFields, kind: z.literal('failed'), errorCode: z.string() }),
  z.strictObject({ ...eventFields, kind: z.literal('url_changed'), url: z.string() }),
  z.strictObject({ ...eventFields, kind: z.literal('title_changed'), title: z.string() }),
  z.strictObject({ ...eventFields, kind: z.literal('favicon_changed'), faviconUrl }),
  z.strictObject({ ...eventFields, kind: z.literal('history_changed'), ...historyFields }),
  z.strictObject({
    ...eventFields,
    kind: z.literal('tab_opened'),
    tab: PreviewTabSnapshotSchema,
    openerTabId: previewTabId.optional(),
  }),
  z.strictObject({ ...eventFields, kind: z.literal('tab_closed') }),
  z.strictObject({
    ...eventFields,
    kind: z.literal('process_failed'),
    failureKind: z.int(),
  }),
]);
export type PreviewTabEvent = z.infer<typeof PreviewTabEventSchema>;

export const PersistedPreviewTabsSchema = z.strictObject({
  tabs: z.array(
    z.strictObject({
      url: z.string(),
      title: z.string(),
      order: z.int().nonnegative(),
    }),
  ),
  activeIndex: z.int().nonnegative(),
});
export type PersistedPreviewTabs = z.infer<typeof PersistedPreviewTabsSchema>;

export const DEFAULT_BLANK_TAB_URL = 'about:blank';

export const PersistedBrowserTabRecordSchema = z.strictObject({
  url: z.string(),
  title: z.string(),
  order: z.int().nonnegative(),
  active: z.boolean(),
});
export type PersistedBrowserTabRecord = z.infer<typeof PersistedBrowserTabRecordSchema>;

const PersistedBrowserTabListSchema = z.strictObject({
  tabs: z.array(PersistedBrowserTabRecordSchema).min(1).max(64),
});

export const RestoredBrowserTabSchema = z.strictObject({
  url: z.string(),
  title: z.string(),
  order: z.int().nonnegative(),
  active: z.boolean(),
  loadMode: z.enum(['eager', 'lazy']),
});
export type RestoredBrowserTab = z.infer<typeof RestoredBrowserTabSchema>;

export const BrowserTabsRestorePlanSchema = z.strictObject({
  tabs: z.array(RestoredBrowserTabSchema).min(1).max(64),
  activeIndex: z.int().nonnegative(),
  fallbackUsed: z.boolean(),
});
export type BrowserTabsRestorePlan = z.infer<typeof BrowserTabsRestorePlanSchema>;

export function defaultBlankRestorePlan(): BrowserTabsRestorePlan {
  return {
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
  };
}

/**
 * Validates persisted per-project tabs and builds a lazy-restore plan where ONLY
 * the active tab is loaded eagerly (`loadMode: 'eager'`). Any corrupt, empty,
 * or out-of-range state fails closed to a single blank eager tab.
 */
export function planLazyTabRestore(raw: unknown): BrowserTabsRestorePlan {
  let entries: Array<{ readonly url: string; readonly title: string; readonly order: number }>;
  let activeOriginalIndex: number;

  const indexed = PersistedPreviewTabsSchema.safeParse(raw);
  if (indexed.success) {
    if (
      indexed.data.tabs.length === 0 ||
      indexed.data.tabs.length > 64 ||
      indexed.data.activeIndex >= indexed.data.tabs.length
    ) {
      return defaultBlankRestorePlan();
    }
    entries = indexed.data.tabs;
    activeOriginalIndex = indexed.data.activeIndex;
  } else {
    const flagged = PersistedBrowserTabListSchema.safeParse(raw);
    if (!flagged.success) {
      return defaultBlankRestorePlan();
    }
    const activeIndices = flagged.data.tabs
      .map((tab, idx) => (tab.active ? idx : -1))
      .filter((idx) => idx >= 0);
    if (activeIndices.length !== 1 || activeIndices[0] === undefined) {
      return defaultBlankRestorePlan();
    }
    entries = flagged.data.tabs;
    activeOriginalIndex = activeIndices[0];
  }

  const activeEntry = entries[activeOriginalIndex];
  const ordered = entries
    .map((entry, idx) => ({ entry, idx }))
    .sort((a, b) => a.entry.order - b.entry.order || a.idx - b.idx);
  const activeIndex = ordered.findIndex((item) => item.entry === activeEntry);
  if (activeIndex < 0) {
    return defaultBlankRestorePlan();
  }

  return {
    tabs: ordered.map(({ entry }, idx) => {
      const active = idx === activeIndex;
      return {
        url: entry.url,
        title: entry.title,
        order: idx,
        active,
        loadMode: active ? 'eager' : 'lazy',
      };
    }),
    activeIndex,
    fallbackUsed: false,
  };
}

const PROTOCOL_VERSION = 1 as const;
const msgId = z.string().min(1).max(64);
const projectIdSchema = z.string().min(1).max(128);

function browserTabsEnvelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: msgId,
    type: z.literal(type),
    payload,
  });
}

export const browserTabsMessageSchema = z.discriminatedUnion('type', [
  browserTabsEnvelope('browser.tabs.load', z.strictObject({ projectId: projectIdSchema })),
  browserTabsEnvelope(
    'browser.tabs.save',
    z.strictObject({
      projectId: projectIdSchema,
      state: z.union([PersistedPreviewTabsSchema, PersistedBrowserTabListSchema]),
    }),
  ),
  browserTabsEnvelope(
    'browser.tabs.state',
    z.strictObject({
      projectId: projectIdSchema,
      tabs: z.array(RestoredBrowserTabSchema).min(1).max(64),
      activeIndex: z.int().nonnegative(),
      fallbackUsed: z.boolean(),
    }),
  ),
]);
export type BrowserTabsMessage = z.infer<typeof browserTabsMessageSchema>;

export const BROWSER_TABS_MESSAGE_TYPES = [
  'browser.tabs.load',
  'browser.tabs.save',
  'browser.tabs.state',
] as const;
