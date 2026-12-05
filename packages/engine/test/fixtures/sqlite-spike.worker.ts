import { Database } from 'bun:sqlite';

// Module-scoped redeclaration of the worker global (Bun docs pattern); emits no code.
declare const self: Worker;

self.onmessage = () => {
  try {
    const db = new Database(':memory:', { strict: true });
    const row = db.query<{ version: string }, []>('SELECT sqlite_version() AS version').get();
    db.run('CREATE VIRTUAL TABLE fts5_probe USING fts5(body)');
    db.run("INSERT INTO fts5_probe (body) VALUES ('hello worker')");
    const hit = db
      .query<{ n: number }, []>(
        "SELECT count(*) AS n FROM fts5_probe WHERE fts5_probe MATCH 'worker'",
      )
      .get();
    db.close();
    self.postMessage({ ok: true, version: row?.version ?? '', ftsHits: hit?.n ?? 0 });
  } catch (error) {
    self.postMessage({
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
