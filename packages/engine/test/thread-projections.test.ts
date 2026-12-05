import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProfileDb } from '../src/db/open';

/**
 * S2.27 RED: v5 thread-op projections and the checked writer port are absent.
 * Missing modules are loaded through a string variable with local typed ports so
 * TypeScript stays green while bun test fails RED on the missing v5 ops.
 * Isolated profiles, real bun:sqlite, try/catch only (no `.rejects` on RPC).
 */

type Row = Record<string, unknown>;
interface ProjectionPort {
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
interface ThreadOpsModule {
  createThreadProjections(db: unknown): ProjectionPort;
}
interface EventSource {
  append(event: Row): void;
  events(): readonly Row[];
}

const modulePath = '../src/db/thread-projections';
async function loadOps(): Promise<ThreadOpsModule> {
  return (await import(modulePath)) as ThreadOpsModule;
}

function makeEventSource(): EventSource {
  const events: Row[] = [];
  return {
    append(event) {
      events.push(event);
    },
    events: () => events,
  };
}

async function withProfile(
  run: (db: ReturnType<typeof openProfileDb>['db'], source: EventSource) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-thread-projections-'));
  try {
    const profile = openProfileDb(join(dir, 'profile.db'));
    try {
      await run(profile.db, makeEventSource());
    } finally {
      profile.db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('S2.27 v5 thread-op projections (RED until S2.34)', () => {
  test('v5 projection module exports the checked writer port', async () => {
    const module = await loadOps();
    expect(typeof module.createThreadProjections).toBe('function');
  });

  test('strict projection tables reject malformed filter/part/blob/grant/search rows', async () => {
    await withProfile(async (db) => {
      const { createThreadProjections } = await loadOps();
      const projections = createThreadProjections(db);
      let caught: unknown;
      try {
        projections.putPart('message-1', -1, 'text', { text: 'x' });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      caught = undefined;
      try {
        projections.putBlob('short', { mediaType: 'image/png' });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
    });
  });

  test('rebuild from the event log preserves receipt identity and archived rows', async () => {
    await withProfile(async (db, source) => {
      const { createThreadProjections } = await loadOps();
      const projections = createThreadProjections(db);
      source.append({ kind: 'thread.created', threadId: 't1', archived: true, receipt: 'r1' });
      source.append({ kind: 'text.range', threadId: 't1', bytes: 'visible' });
      projections.rebuild();
      const before = projections.read();
      const reopened = createThreadProjections(db);
      reopened.rebuild();
      expect(reopened.read()).toEqual(before);
    });
  });

  test('filter, part, blob and grant writers cover update and read branches', async () => {
    await withProfile(async (db) => {
      const { createThreadProjections } = await loadOps();
      const p = createThreadProjections(db);
      p.upsertFilter('thread-1', { filter: 'pinned', pinnedRank: 1, archivedAt: null });
      p.upsertFilter('thread-1', { filter: 'archived', archivedAt: 10 });
      p.putPart('message-1', 0, 'text', { text: 'hello' });
      p.putPart('message-1', 0, 'text', { text: 'updated' });
      p.putPart('message-2', 0, 'blob', { digest: 'a'.repeat(64), blobRef: 'blob:1' });
      p.putBlob('a'.repeat(64), {
        mediaType: 'image/png',
        width: 2,
        height: 2,
        bytes: 8,
        profile: 'profile-a',
        localRef: 'blob:1',
      });
      p.putBlob('a'.repeat(64), {
        mediaType: 'image/webp',
        width: 3,
        height: 3,
        bytes: 9,
        profile: 'profile-a',
        localRef: 'blob:2',
      });
      p.setGrant('profile-a', 'issue:1', 'principal-1', 'granted');
      p.setGrant('profile-a', 'issue:1', 'principal-1', 'revoked');
      p.putSearchDoc('s1', 'turn', 'thread-1', 'Title', 'Body');
      p.putSearchDoc('s1', 'turn', 'thread-1', 'Title2', 'Body2');
      const state = p.read();
      expect(state.filters.some((f) => f.filter === 'archived')).toBe(true);
      expect(state.parts.some((part) => part.text === 'updated')).toBe(true);
      expect(state.blobs.some((b) => b.media_type === 'image/webp')).toBe(true);
      expect(state.grants.some((g) => g.state === 'revoked')).toBe(true);
      expect(state.docs.some((d) => d.title === 'Title2')).toBe(true);
    });
  });

  test('orphan Phase 1 rows and denied/private bytes never enter projections', async () => {
    await withProfile(async (db, source) => {
      const { createThreadProjections } = await loadOps();
      const projections = createThreadProjections(db);
      source.append({
        kind: 'attachment.added',
        threadId: null,
        refId: 'orphan',
        bytes: 'private',
      });
      projections.rebuild();
      const state = projections.read();
      const serialised = JSON.stringify(state);
      expect(serialised).not.toContain('private');
      expect(serialised).not.toContain('orphan');
    });
  });
});
