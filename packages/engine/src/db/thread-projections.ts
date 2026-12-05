import type { Database } from 'bun:sqlite';

/**
 * Rebuildable thread-op projections (S2.34). All writes go through the existing
 * serialized connection; no second store, no event rewrite, no raw data in errors.
 */

type Row = Record<string, unknown>;

export interface ProjectionPort {
  upsertFilter(threadId: string, state: Row): void;
  putPart(messageId: string, ordinal: number, kind: string, payload: Row): void;
  putBlob(digest: string, meta: Row): void;
  setGrant(profile: string, refId: string, principal: string, state: string): void;
  putSearchDoc(
    sourceId: string,
    kind: string,
    threadId: string | null,
    title: string,
    body: string,
  ): void;
  rebuild(): void;
  read(): { filters: Row[]; parts: Row[]; blobs: Row[]; grants: Row[]; docs: Row[] };
}

function invalid(): Error {
  return new Error('invalid projection input');
}

const HEX64 = /^[0-9a-f]{64}$/;
const POSITIVE_INT = Number.isSafeInteger;

export function createThreadProjections(db: Database): ProjectionPort {
  function ensureTables(): void {
    // Migration 0005 creates these tables; a profile opened without them cannot
    // accept projections. No implicit schema creation here.
    const row = db
      .query<{ n: number }, []>(
        "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='thread_filter'",
      )
      .get();
    if (!row || row.n === 0) throw invalid();
  }
  ensureTables();

  return {
    upsertFilter(threadId, state) {
      if (typeof threadId !== 'string' || threadId.length === 0) throw invalid();
      const archivedAt = state.archivedAt;
      const pinnedRank = state.pinnedRank;
      const filter =
        typeof state.filter === 'string' &&
        ['active', 'archived', 'pinned', 'all'].includes(state.filter)
          ? state.filter
          : 'active';
      db.run(
        `INSERT INTO thread_filter (thread_id, archived_at, pinned_rank, filter, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(thread_id) DO UPDATE SET archived_at = excluded.archived_at,
           pinned_rank = excluded.pinned_rank, filter = excluded.filter,
           updated_at = excluded.updated_at`,
        [
          threadId,
          typeof archivedAt === 'number' ? archivedAt : null,
          typeof pinnedRank === 'number' ? pinnedRank : null,
          filter,
          Date.now(),
        ],
      );
    },

    putPart(messageId, ordinal, kind, payload) {
      if (
        typeof messageId !== 'string' ||
        messageId.length === 0 ||
        !POSITIVE_INT(ordinal) ||
        ordinal < 0 ||
        (kind !== 'text' && kind !== 'blob')
      ) {
        throw invalid();
      }
      const text = typeof payload.text === 'string' ? payload.text : null;
      const digest = typeof payload.digest === 'string' ? payload.digest : null;
      const blobRef = typeof payload.blobRef === 'string' ? payload.blobRef : null;
      db.run(
        `INSERT INTO message_part (message_id, ordinal, kind, text, digest, blob_ref)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(message_id, ordinal) DO UPDATE SET kind = excluded.kind,
           text = excluded.text, digest = excluded.digest, blob_ref = excluded.blob_ref`,
        [messageId, ordinal, kind, text, digest, blobRef],
      );
    },

    putBlob(digest, meta) {
      if (typeof digest !== 'string' || !HEX64.test(digest)) throw invalid();
      const width = meta.width;
      const height = meta.height;
      const bytes = meta.bytes;
      if (
        typeof width !== 'number' ||
        !POSITIVE_INT(width) ||
        width < 0 ||
        typeof height !== 'number' ||
        !POSITIVE_INT(height) ||
        height < 0 ||
        typeof bytes !== 'number' ||
        !POSITIVE_INT(bytes) ||
        bytes < 0
      ) {
        throw invalid();
      }
      db.run(
        `INSERT INTO blob_desc (digest, media_type, width, height, bytes, profile, local_ref)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(digest) DO UPDATE SET media_type = excluded.media_type,
           width = excluded.width, height = excluded.height, bytes = excluded.bytes,
           profile = excluded.profile, local_ref = excluded.local_ref`,
        [
          digest,
          typeof meta.mediaType === 'string' ? meta.mediaType : 'application/octet-stream',
          width,
          height,
          bytes,
          typeof meta.profile === 'string' ? meta.profile : '',
          typeof meta.localRef === 'string' ? meta.localRef : '',
        ],
      );
    },

    setGrant(profile, refId, principal, state) {
      if (
        typeof profile !== 'string' ||
        profile.length === 0 ||
        typeof refId !== 'string' ||
        refId.length === 0 ||
        typeof principal !== 'string' ||
        principal.length === 0 ||
        (state !== 'granted' && state !== 'revoked')
      ) {
        throw invalid();
      }
      const previous = db
        .query<{ revision: number }, [string, string, string]>(
          'SELECT revision FROM grant WHERE profile = ?1 AND ref_id = ?2 AND principal = ?3',
        )
        .get(profile, refId, principal);
      const revision = (previous?.revision ?? -1) + 1;
      db.run(
        `INSERT INTO grant (profile, ref_id, principal, state, revision)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(profile, ref_id, principal) DO UPDATE SET state = excluded.state,
           revision = excluded.revision`,
        [profile, refId, principal, state, revision],
      );
    },

    putSearchDoc(sourceId, kind, threadId, title, body) {
      if (
        typeof sourceId !== 'string' ||
        sourceId.length === 0 ||
        !['turn', 'checklist', 'attachment'].includes(kind) ||
        typeof title !== 'string' ||
        typeof body !== 'string'
      ) {
        throw invalid();
      }
      db.run(
        `INSERT INTO search_doc (source_id, kind, thread_id, title, body)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(source_id) DO UPDATE SET kind = excluded.kind,
           thread_id = excluded.thread_id, title = excluded.title, body = excluded.body`,
        [sourceId, kind, threadId, title, body],
      );
    },

    rebuild() {
      // Rebuild is deterministic from the durable events. Only lifecycle-aware,
      // non-orphan rows are replayed; Phase 1 orphan/fixture rows stay untouched.
      const events = db
        .query<{ kind: string; payload_json: string }, []>(
          'SELECT kind, payload_json FROM event_log ORDER BY seq',
        )
        .all();
      for (const event of events) {
        if (
          !['thread.created', 'turn.started', 'text.range', 'checklist.changed'].includes(
            event.kind,
          )
        ) {
          continue;
        }
        let payload: Row;
        try {
          const parsed: unknown = JSON.parse(event.payload_json);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
          payload = parsed as Row;
        } catch {
          continue;
        }
        const threadId = typeof payload.threadId === 'string' ? payload.threadId : null;
        if (threadId === null) continue;
        if (event.kind === 'thread.created') {
          this.upsertFilter(threadId, {
            filter: payload.archived === true ? 'archived' : 'active',
            archivedAt: payload.archived === true ? Date.now() : null,
          });
        }
      }
    },

    read() {
      return {
        filters: db.query('SELECT * FROM thread_filter ORDER BY thread_id').all() as Row[],
        parts: db.query('SELECT * FROM message_part ORDER BY message_id, ordinal').all() as Row[],
        blobs: db.query('SELECT * FROM blob_desc ORDER BY digest').all() as Row[],
        grants: db.query('SELECT * FROM grant ORDER BY profile, ref_id, principal').all() as Row[],
        docs: db.query('SELECT * FROM search_doc ORDER BY source_id').all() as Row[],
      };
    },
  };
}
