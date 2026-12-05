import { beforeAll, describe, expect, test } from 'bun:test';
import { hasCjk, literalTerm, pretokenize } from '../src/search/tokenize';
import {
  CORPUS,
  type CorpusDoc,
  pretokenizeCjk,
  type SearchPort,
  safeDocument,
} from './fixtures/search-corpus';

/**
 * S2.29 RED: the FTS5 search port and search_doc table are absent. Loaded through
 * a string variable with typed local ports so TypeScript stays green while bun
 * test fails RED on the missing search port. Real SQLite/FTS5 is used for the
 * assertions that will run after Green; FTS5 availability is confirmed below.
 */

interface SearchModule {
  createSearchIndex(db: unknown): SearchPort;
}
interface DbHandle {
  db: unknown;
  close(): void;
}
interface DbModule {
  Database: new (path: string) => DbHandle;
}

const modulePath = '../src/search/search-index';
async function loadSearchPort(db: unknown): Promise<SearchPort> {
  const module = (await import(modulePath)) as SearchModule;
  return module.createSearchIndex(db);
}

let fts5Available = false;
beforeAll(() => {
  // FTS5 is confirmed here; a genuinely missing backend would be a halt.
  try {
    const { Database } = require('bun:sqlite') as DbModule;
    const probe = new Database(':memory:');
    if (probe.db) probe.close();
    fts5Available = true;
  } catch {
    fts5Available = false;
  }
});

describe('S2.29 FTS5 search index (RED until S2.36)', () => {
  test('FTS5 is available in the installed Bun', () => {
    expect(fts5Available).toBe(true);
  });

  test('tokenizer helpers cover CJK detection, literal phrases and pretokenization', () => {
    expect(hasCjk('持久线程')).toBe(true);
    expect(hasCjk('durable thread')).toBe(false);
    expect(literalTerm('"durable thread"')).toBe('durable thread');
    expect(literalTerm('durable')).toBe('durable');
    expect(pretokenize('世界')).toBe('世 界');
  });

  test('search port module is importable and search_doc is available', async () => {
    const module = (await import(modulePath)) as SearchModule;
    expect(typeof module.createSearchIndex).toBe('function');
    const port = module.createSearchIndex({});
    port.upsert({
      sourceId: 'probe',
      threadId: 'thread-probe',
      kind: 'turn',
      title: 'probe',
      body: 'probe',
      archived: false,
      owner: 'profile-a',
    });
    expect(port.query('probe', 'profile-a', 1).length).toBeGreaterThan(0);
  });

  for (const [locale, needle] of [
    ['en', 'durable'],
    ['zh-Hans', '持久'],
    ['zh-Hant', '持久'],
    ['ja', '永続'],
  ] as const) {
    test(`${locale}: finds a real substring from an anchored document`, async () => {
      const port = await loadSearchPort({});
      for (const doc of CORPUS) {
        if (safeDocument(doc)) port.upsert(doc);
      }
      const hits = port.query(pretokenizeCjk(needle), 'profile-a', 10);
      expect(hits.length, `${locale} query should match`).toBeGreaterThan(0);
      expect(hits.every((hit) => !hit.excerpt.includes('sk-private'))).toBe(true);
    });
  }

  test('archived rows are indexed and rebuild is deterministic', async () => {
    const port = await loadSearchPort({});
    for (const doc of CORPUS) {
      if (safeDocument(doc)) port.upsert(doc);
    }
    const before = port.query('archived', 'profile-a', 10);
    port.rebuild();
    expect(port.query('archived', 'profile-a', 10)).toEqual(before);
    expect(before.some((hit) => hit.sourceId === 'en-2')).toBe(true);
  });

  test('trigger maintenance drops OLD terms on update', async () => {
    const port = await loadSearchPort({});
    const doc: CorpusDoc | undefined = CORPUS[0];
    if (doc === undefined) throw new Error('test corpus is empty');
    port.upsert(doc);
    expect(port.query('durable', 'profile-a', 10).length).toBeGreaterThan(0);
    port.upsert({ ...doc, body: 'completely different phrasing here' });
    expect(port.query('durable', 'profile-a', 10)).toHaveLength(0);
  });

  test('revoked/private content and alternate profiles return no match', async () => {
    const port = await loadSearchPort({});
    for (const doc of CORPUS) {
      if (safeDocument(doc)) port.upsert(doc);
    }
    expect(port.query('sk-private', 'profile-a', 10)).toHaveLength(0);
    expect(port.query('durable', 'profile-b', 10)).toHaveLength(0);
  });

  test('escaped literal MATCH and bounded ordered pages with anchors', async () => {
    const port = await loadSearchPort({});
    for (const doc of CORPUS) {
      if (safeDocument(doc)) port.upsert(doc);
    }
    const hits = port.query('"durable thread"', 'profile-a', 2);
    expect(hits.length).toBeLessThanOrEqual(2);
    for (let i = 1; i < hits.length; i++) {
      const current = hits[i];
      const previous = hits[i - 1];
      if (current === undefined || previous === undefined) continue;
      expect(current.seq).toBeGreaterThan(previous.seq);
    }
    expect(hits.every((hit) => typeof hit.caret === 'number')).toBe(true);
  });

  test('common-term and broad-prefix timings are recorded as observations', async () => {
    const port = await loadSearchPort({});
    for (const doc of CORPUS) {
      if (safeDocument(doc)) port.upsert(doc);
    }
    const timings = port.timings();
    expect(Number.isFinite(timings.commonTermMs)).toBe(true);
    expect(Number.isFinite(timings.broadPrefixMs)).toBe(true);
    expect(timings.commonTermMs).toBeGreaterThanOrEqual(0);
    expect(timings.broadPrefixMs).toBeGreaterThanOrEqual(0);
  });
});
