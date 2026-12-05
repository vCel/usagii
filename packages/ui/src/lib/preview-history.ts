import { redactPreviewNote, validateTargetUrl } from './preview-session';

export interface PreviewHistoryEntry {
  readonly url: string;
  readonly title: string;
  readonly visitedAt: number;
}

interface PreviewHistoryOptions {
  projectId: string;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  maxEntries?: number;
}

interface PreviewHistory {
  record(entry: PreviewHistoryEntry): void;
  suggest(query: string): readonly PreviewHistoryEntry[];
  remove(url: string): void;
  clear(): void;
  moveSelection(delta: number): number;
}

function isSafeEntry(value: unknown): value is PreviewHistoryEntry {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('url' in value) ||
    typeof value.url !== 'string' ||
    !('title' in value) ||
    typeof value.title !== 'string' ||
    !('visitedAt' in value) ||
    typeof value.visitedAt !== 'number' ||
    !Number.isFinite(value.visitedAt)
  ) {
    return false;
  }

  try {
    const { search, searchParams } = new URL(validateTargetUrl(value.url));
    if (redactPreviewNote(search) !== search) return false;
    for (const [key, decodedValue] of searchParams) {
      const parameter = `${key}=${decodedValue}`;
      if (redactPreviewNote(parameter) !== parameter) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function loadEntries(
  storage: PreviewHistoryOptions['storage'],
  key: string,
): PreviewHistoryEntry[] {
  try {
    const data: unknown = JSON.parse(storage.getItem(key) ?? '[]');
    return Array.isArray(data) ? data.filter(isSafeEntry) : [];
  } catch {
    return [];
  }
}

export function createPreviewHistory(options: PreviewHistoryOptions): PreviewHistory {
  const { projectId, storage, maxEntries = 100 } = options;
  const key = `preview-history:${projectId}`;
  const limit = Math.max(0, maxEntries);
  const newestFirst = (a: PreviewHistoryEntry, b: PreviewHistoryEntry) => b.visitedAt - a.visitedAt;
  let entries = loadEntries(storage, key).sort(newestFirst).slice(0, limit);
  let query = '';
  let selection = -1;

  function matchingEntries(): PreviewHistoryEntry[] {
    return entries.filter(
      (entry) =>
        entry.url.toLowerCase().includes(query) || entry.title.toLowerCase().includes(query),
    );
  }

  function persist(next: PreviewHistoryEntry[]): void {
    storage.setItem(key, JSON.stringify(next));
    entries = next;
    selection = -1;
  }

  return {
    record({ url, title, visitedAt }) {
      const entry = { url, title, visitedAt };
      if (!isSafeEntry(entry)) return;
      const previous = entries.find((visit) => visit.url === url);
      if (previous && previous.visitedAt > visitedAt) return;
      const next = [entry, ...entries.filter((visit) => visit.url !== url)];
      persist(next.sort(newestFirst).slice(0, limit));
    },
    suggest(text) {
      const nextQuery = text.trim().toLowerCase();
      if (query !== nextQuery) selection = -1;
      query = nextQuery;
      return matchingEntries();
    },
    remove(url) {
      persist(entries.filter((entry) => entry.url !== url));
    },
    clear() {
      storage.removeItem(key);
      entries = [];
      selection = -1;
    },
    moveSelection(delta) {
      const count = matchingEntries().length;
      if (count === 0) return -1;
      selection = Math.max(0, Math.min(count - 1, selection + delta));
      return selection;
    },
  };
}
