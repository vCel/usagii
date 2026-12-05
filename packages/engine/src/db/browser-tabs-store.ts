import type { Database } from 'bun:sqlite';
import {
  type BrowserTabsRestorePlan,
  DEFAULT_BLANK_TAB_URL,
  defaultBlankRestorePlan,
  type PersistedBrowserTabRecord,
  type PersistedPreviewTabs,
  PersistedPreviewTabsSchema,
  planLazyTabRestore,
} from '@usagii/shared';
import { redactSensitiveText } from '../preview/trace-redaction';
import { DbError } from './errors';

interface BrowserTabStateRow {
  project_id: string;
  state_json: string;
  updated_at: number;
}

export type PersistedTabsInput =
  | PersistedPreviewTabs
  | { readonly tabs: readonly PersistedBrowserTabRecord[] };

export interface SaveProjectTabsInput {
  readonly projectId: string;
  readonly state: PersistedTabsInput;
}

export interface ProjectTabsKeyInput {
  readonly projectId: string;
}

export interface BrowserTabsStore {
  saveProjectTabs(input: SaveProjectTabsInput): PersistedPreviewTabs;
  loadProjectTabs(input: ProjectTabsKeyInput): BrowserTabsRestorePlan;
  deleteProjectTabs(input: ProjectTabsKeyInput): void;
}

export interface LazyTabLoader {
  openTab(url: string): Promise<string>;
  switchTab(tabId: string): Promise<void>;
}

export interface LazyTabRestorer {
  start(): Promise<void>;
  activate(index: number): Promise<string | null>;
  isLoaded(index: number): boolean;
  loadedTabId(index: number): string | null;
}

function normalizeProjectId(projectId: string): string {
  const trimmed = projectId.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    throw new DbError('malformed', 'projectId must be a non-empty string up to 128 chars');
  }
  return trimmed;
}

/**
 * Allows only `about:blank` or non-credentialed `http:`/`https:` URLs whose
 * path, query, and fragment carry no secrets detected by `redactSensitiveText`.
 */
export function isSafePersistableTabUrl(rawUrl: string): boolean {
  if (rawUrl === DEFAULT_BLANK_TAB_URL) {
    return true;
  }
  if (redactSensitiveText(rawUrl) !== rawUrl) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.hostname.length === 0 || parsed.username.length > 0 || parsed.password.length > 0) {
    return false;
  }
  if (
    redactSensitiveText(parsed.href) !== parsed.href ||
    redactSensitiveText(parsed.search) !== parsed.search ||
    redactSensitiveText(parsed.hash) !== parsed.hash
  ) {
    return false;
  }
  for (const [key, value] of parsed.searchParams) {
    const param = `${key}=${value}`;
    if (redactSensitiveText(param) !== param) {
      return false;
    }
  }
  return true;
}

/**
 * Drops secret-bearing or disallowed URLs, redacts titles, compacts `order`,
 * and preserves the active tab or fails closed to a single blank tab.
 */
export function sanitizePersistedTabs(input: PersistedTabsInput): PersistedPreviewTabs {
  const rawTabs = input.tabs;
  let activeSourceIndex = 0;
  if ('activeIndex' in input && Number.isInteger(input.activeIndex) && input.activeIndex >= 0) {
    activeSourceIndex = input.activeIndex;
  } else {
    const flaggedIndex = rawTabs.findIndex((tab) => 'active' in tab && tab.active === true);
    activeSourceIndex = Math.max(flaggedIndex, 0);
  }

  const ordered = rawTabs
    .map((tab, originalIndex) => ({
      tab,
      isActive: originalIndex === activeSourceIndex,
      originalIndex,
    }))
    .sort((a, b) => a.tab.order - b.tab.order || a.originalIndex - b.originalIndex);

  const safeTabs: Array<{ url: string; title: string; order: number }> = [];
  let activeIndex = 0;
  for (const item of ordered) {
    if (!isSafePersistableTabUrl(item.tab.url)) {
      continue;
    }
    if (item.isActive) {
      activeIndex = safeTabs.length;
    }
    safeTabs.push({
      url: item.tab.url,
      title: redactSensitiveText(item.tab.title),
      order: safeTabs.length,
    });
  }

  if (safeTabs.length === 0) {
    return {
      tabs: [{ url: DEFAULT_BLANK_TAB_URL, title: '', order: 0 }],
      activeIndex: 0,
    };
  }

  return {
    tabs: safeTabs,
    activeIndex: Math.min(activeIndex, safeTabs.length - 1),
  };
}

/**
 * Per-project SQLite store for persisted browser preview tabs (R11).
 */
export function createBrowserTabsStore(db: Database, now: () => number): BrowserTabsStore {
  return {
    saveProjectTabs(input) {
      const projectId = normalizeProjectId(input.projectId);
      const sanitized = sanitizePersistedTabs(input.state);
      const stateJson = JSON.stringify(sanitized);
      const updatedAt = now();
      db.query(
        `INSERT INTO browser_tab_state (project_id, state_json, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(project_id) DO UPDATE SET
           state_json = excluded.state_json,
           updated_at = excluded.updated_at`,
      ).run(projectId, stateJson, updatedAt);
      return sanitized;
    },

    loadProjectTabs(input) {
      const projectId = normalizeProjectId(input.projectId);
      const row = db
        .query<BrowserTabStateRow, [string]>(
          `SELECT project_id, state_json, updated_at
           FROM browser_tab_state WHERE project_id = ?1`,
        )
        .get(projectId);
      if (!row) {
        return defaultBlankRestorePlan();
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.state_json);
      } catch {
        return defaultBlankRestorePlan();
      }
      const checked = PersistedPreviewTabsSchema.safeParse(parsed);
      if (!checked.success || checked.data.tabs.length === 0) {
        return defaultBlankRestorePlan();
      }
      if (checked.data.tabs.some((tab) => !isSafePersistableTabUrl(tab.url))) {
        return defaultBlankRestorePlan();
      }
      return planLazyTabRestore(checked.data);
    },

    deleteProjectTabs(input) {
      const projectId = normalizeProjectId(input.projectId);
      db.query('DELETE FROM browser_tab_state WHERE project_id = ?1').run(projectId);
    },
  };
}

/**
 * Restores ONLY the eager active tab at startup and lazily materializes other
 * tabs when the user selects them.
 */
export function createLazyTabRestorer(
  plan: BrowserTabsRestorePlan,
  loader: LazyTabLoader,
): LazyTabRestorer {
  const loadedIds = new Map<number, string>();

  async function ensureLoaded(index: number): Promise<string | null> {
    const tab = plan.tabs[index];
    if (!tab) {
      return null;
    }
    const existing = loadedIds.get(index);
    if (existing !== undefined) {
      return existing;
    }
    const tabId = await loader.openTab(tab.url);
    loadedIds.set(index, tabId);
    return tabId;
  }

  return {
    async start() {
      await ensureLoaded(plan.activeIndex);
    },
    async activate(index) {
      const existing = loadedIds.get(index);
      if (existing !== undefined) {
        await loader.switchTab(existing);
        return existing;
      }
      return await ensureLoaded(index);
    },
    isLoaded(index) {
      return loadedIds.has(index);
    },
    loadedTabId(index) {
      return loadedIds.get(index) ?? null;
    },
  };
}
