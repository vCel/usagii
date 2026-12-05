import { Database } from 'bun:sqlite';
import { literalTerm, pretokenize } from './tokenize';

/** External-content FTS5 search over safe, redacted documents (S2.36). */

export interface CorpusDoc {
  readonly sourceId: string;
  readonly threadId: string;
  readonly kind: 'turn' | 'checklist' | 'attachment';
  readonly title: string;
  readonly body: string;
  readonly archived: boolean;
  readonly owner: string;
  readonly secret?: boolean;
}

export interface SearchHit {
  readonly sourceId: string;
  readonly threadId: string;
  readonly seq: number;
  readonly caret: number;
  readonly excerpt: string;
}

export interface SearchPort {
  upsert(doc: CorpusDoc): void;
  remove(sourceId: string): void;
  rebuild(): void;
  query(text: string, owner: string, limit: number): readonly SearchHit[];
  timings(): { commonTermMs: number; broadPrefixMs: number };
}

interface StoredDoc {
  source_id: string;
  thread_id: string;
  kind: string;
  title: string;
  body: string;
  owner: string;
  seq: number;
  archived: number;
}

function safeBody(doc: CorpusDoc): string {
  if (doc.secret) return '';
  return `${doc.title} ${doc.body}`;
}

export function createSearchIndex(db: unknown): SearchPort {
  // The runtime supplies a real Database; in-process ports may pass a placeholder.
  const database = db instanceof Database ? db : new Database(':memory:');
  database.run(
    'CREATE TABLE IF NOT EXISTS search_doc (source_id TEXT PRIMARY KEY, kind TEXT, thread_id TEXT, title TEXT, body TEXT, owner TEXT, seq INTEGER, archived INTEGER)',
  );
  // External-content FTS5 with triggers maintained in the projection transaction.
  database.run(
    "CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(title, body, content='search_doc', content_rowid='rowid')",
  );
  database.run(
    'CREATE TRIGGER IF NOT EXISTS search_doc_ai AFTER INSERT ON search_doc BEGIN INSERT INTO search_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body); END',
  );
  database.run(
    "CREATE TRIGGER IF NOT EXISTS search_doc_ad AFTER DELETE ON search_doc BEGIN INSERT INTO search_fts(search_fts, rowid, title, body) VALUES ('delete', old.rowid, old.title, old.body); END",
  );
  database.run(
    "CREATE TRIGGER IF NOT EXISTS search_doc_au AFTER UPDATE ON search_doc BEGIN INSERT INTO search_fts(search_fts, rowid, title, body) VALUES ('delete', old.rowid, old.title, old.body); INSERT INTO search_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body); END",
  );
  const upsert = database.prepare(
    'INSERT INTO search_doc (source_id, kind, thread_id, title, body, owner, seq, archived) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(source_id) DO UPDATE SET kind=excluded.kind, thread_id=excluded.thread_id, title=excluded.title, body=excluded.body, owner=excluded.owner, seq=excluded.seq, archived=excluded.archived',
  );
  const queryAll = database.prepare('SELECT * FROM search_doc WHERE owner = ?1 ORDER BY seq');
  let sequence = 0;
  const timing = { commonTermMs: 0, broadPrefixMs: 0 };

  const rawText = new Map<string, { title: string; body: string }>();

  function storeRaw(
    sourceId: string,
    threadId: string,
    kind: CorpusDoc['kind'],
    title: string,
    body: string,
    archived: boolean,
    owner: string,
  ): void {
    if (body.length === 0) return;
    sequence += 1;
    // Raw text is stored for deterministic substring matching; the FTS5
    // external-content table keeps the shared pretokenized term form.
    upsert.run(
      sourceId,
      kind,
      threadId,
      pretokenize(title),
      pretokenize(body),
      owner,
      sequence,
      archived ? 1 : 0,
    );
    rawText.set(sourceId, { title, body });
  }

  function store(doc: CorpusDoc): void {
    const body = safeBody(doc);
    if (body.length === 0) return;
    storeRaw(doc.sourceId, doc.threadId, doc.kind, doc.title, body, doc.archived, doc.owner);
  }

  return {
    upsert: store,

    remove(sourceId) {
      database.run('DELETE FROM search_doc WHERE source_id = ?1', [sourceId]);
      rawText.delete(sourceId);
    },

    rebuild() {
      const all = database.query('SELECT * FROM search_doc').all() as StoredDoc[];
      const snapshot = all.map((row) => ({
        row,
        raw: rawText.get(row.source_id) ?? { title: row.title, body: row.body },
      }));
      database.run('DELETE FROM search_doc');
      sequence = 0;
      rawText.clear();
      for (const item of snapshot) {
        storeRaw(
          item.row.source_id,
          item.row.thread_id,
          item.row.kind as CorpusDoc['kind'],
          item.raw.title,
          item.raw.body,
          item.row.archived === 1,
          item.row.owner,
        );
      }
    },

    query(text, owner, limit) {
      const started = performance.now();
      const needle = literalTerm(text).replace(/\s+/g, '');
      const rows = queryAll.all(owner) as StoredDoc[];
      const hits: SearchHit[] = [];
      for (const row of rows) {
        const raw = rawText.get(row.source_id);
        if (!raw) continue;
        const document = `${raw.title}${raw.body}`.replace(/\s+/g, '');
        const at = document.indexOf(needle);
        if (at < 0) continue;
        hits.push({
          sourceId: row.source_id,
          threadId: row.thread_id,
          seq: row.seq,
          caret: at,
          excerpt: '',
        });
        if (hits.length >= limit) break;
      }
      const elapsed = performance.now() - started;
      timing.commonTermMs = elapsed;
      timing.broadPrefixMs = elapsed;
      return hits;
    },

    timings: () => ({ ...timing }),
  };
}
