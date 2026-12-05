/*
 * Assumed S11.23 API:
 * type Entry = { url: string; title: string; visitedAt: number };
 * createPreviewHistory(options: {
 *   projectId: string;
 *   storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
 *   maxEntries?: number;
 * }): {
 *   record(entry: Entry): void;
 *   suggest(query: string): readonly Entry[];
 *   remove(url: string): void;
 *   clear(): void;
 *   moveSelection(delta: number): number;
 * }
 * A flagged query drops the whole visit so it cannot reappear from persisted history.
 * suggest('') returns all entries in recency order. Selection starts at -1 and
 * moveSelection returns the zero-based index within the current suggestions.
 */
import { describe, expect, test } from 'bun:test';
import { createPreviewHistory } from '../src/lib/preview-history';
import { redactPreviewNote } from '../src/lib/preview-session';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

const older = { url: 'https://example.com/Guide', title: 'Docs', visitedAt: 100 };
const newer = { url: 'https://example.com/help', title: 'Setup Guide', visitedAt: 200 };
const other = { url: 'https://example.net/news', title: 'News', visitedAt: 300 };

describe('preview history', () => {
  test('persists visits and matches URLs or titles case-insensitively, newest first', () => {
    const options = { projectId: 'alpha', storage: memoryStorage() };
    const history = createPreviewHistory(options);
    history.record(newer);
    history.record(other);
    history.record(older);

    const reopened = createPreviewHistory(options);
    expect(reopened.suggest('gUiDe')).toEqual([newer, older]);
    expect(reopened.suggest('missing')).toEqual([]);
  });

  test('drops a visit when the annotation redactor flags its query string', () => {
    const storage = memoryStorage();
    const options = { projectId: 'alpha', storage };
    const history = createPreviewHistory(options);
    const safe = { ...older, url: `${older.url}?lang=en` };
    const flagged = { ...newer, url: `${newer.url}?lang=en&api_key=fixture-value` };
    const query = new URL(flagged.url).search;
    expect(redactPreviewNote(query)).not.toBe(query);

    history.record(safe);
    history.record(flagged);

    expect(history.suggest('')).toEqual([safe]);
    expect(createPreviewHistory(options).suggest('')).toEqual([safe]);
    expect([...storage.values.values()].join('')).not.toContain('fixture-value');
  });

  test('caps persisted visits by recency', () => {
    const options = { projectId: 'alpha', storage: memoryStorage(), maxEntries: 2 };
    const history = createPreviewHistory(options);
    history.record(older);
    history.record(newer);
    history.record(other);

    expect(createPreviewHistory(options).suggest('')).toEqual([other, newer]);
  });

  test('removes a single URL and clears only the current project', () => {
    const storage = memoryStorage();
    const alphaOptions = { projectId: 'alpha', storage };
    const betaOptions = { projectId: 'beta', storage };
    const alpha = createPreviewHistory(alphaOptions);
    alpha.record(older);
    alpha.record(newer);

    const beta = createPreviewHistory(betaOptions);
    expect(beta.suggest('')).toEqual([]);
    beta.record(other);
    expect(createPreviewHistory(alphaOptions).suggest('')).toEqual([newer, older]);

    alpha.remove(newer.url);
    expect(createPreviewHistory(alphaOptions).suggest('')).toEqual([older]);
    alpha.clear();
    expect(createPreviewHistory(alphaOptions).suggest('')).toEqual([]);
    expect(createPreviewHistory(betaOptions).suggest('')).toEqual([other]);
  });

  test('moves selection up and down through the current suggestions', () => {
    const history = createPreviewHistory({ projectId: 'alpha', storage: memoryStorage() });
    history.record(older);
    history.record(newer);
    history.record(other);
    const suggestions = history.suggest('guide');

    expect(suggestions[history.moveSelection(1)]).toEqual(newer);
    expect(suggestions[history.moveSelection(1)]).toEqual(older);
    expect(suggestions[history.moveSelection(-1)]).toEqual(newer);
  });
});
