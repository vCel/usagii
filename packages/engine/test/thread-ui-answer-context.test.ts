import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createThreadOpsStore } from '../src/db/thread-ops-store';

test('late GenUI answers from compacted turns go into the next ACP prompt exactly once as a delta', () => {
  using db = new Database(':memory:');
  db.exec(`
    CREATE TABLE thread (thread_id TEXT, owner_id TEXT, title TEXT);
    CREATE TABLE turn (thread_id TEXT, turn_id TEXT, ordinal INTEGER);
    CREATE TABLE queued_followups (item_id TEXT, thread_id TEXT, prompt TEXT, payload_json TEXT, created_at INTEGER);
    CREATE TABLE context_pins (thread_id TEXT, kind TEXT, target TEXT);
    CREATE TABLE event_log (seq INTEGER, thread_id TEXT, turn_id TEXT, kind TEXT, payload_json TEXT);
    INSERT INTO thread VALUES ('thread', 'owner', 'Title');
    INSERT INTO turn VALUES ('thread', 'old', 1), ('thread', 'previous', 2),
      ('thread', 'current', 3), ('thread', 'next', 4);
    INSERT INTO event_log VALUES
      (1, 'thread', 'old', 'turn.started', '{"prompt":"old prompt"}'),
      (2, 'thread', 'old', 'ui.action_result', '{"status":"ok","submittedValue":"covered"}'),
      (3, 'thread', 'old', 'turn.ended', '{}'),
      (4, 'thread', 'previous', 'turn.started', '{"prompt":"previous prompt"}'),
      (5, 'thread', 'old', 'ui.action_result', '{"status":"ok","blockId":"old-block","submittedValue":"late"}'),
      (6, 'thread', 'previous', 'ui.action_result', '{"status":"ok","deliveredToWaiter":true,"submittedValue":"consumed"}'),
      (7, 'thread', 'current', 'turn.started', '{"prompt":"current prompt"}'),
      (8, 'thread', 'old', 'ui.action_result', '{"status":"ok","blockId":"old-block","submittedValue":"later"}'),
      (9, 'thread', 'next', 'turn.started', '{}');
  `);
  const store = createThreadOpsStore(db, Date.now);
  const inputs = { principalId: 'owner', threadId: 'thread', afterTurnId: 'old' };
  const current = store.getTurnContextMessages({
    ...inputs,
    beforeTurnId: 'current',
    afterEventSeq: 3,
  });
  expect(current).toEqual({
    context: [{ role: 'user', content: 'previous prompt' }],
    uiAnswerDelta: ['[UI response (old-block)]: "late"'],
  });
  expect(store.getTurnContextMessages({ ...inputs, beforeTurnId: 'current' })).toEqual(current);
  const next = store.getTurnContextMessages({ ...inputs, beforeTurnId: 'next', afterEventSeq: 3 });
  expect(next.uiAnswerDelta).toEqual(['[UI response (old-block)]: "later"']);
  expect(next.context).toContainEqual({
    role: 'user',
    content: '[UI response (old-block)]: "late"',
  });
});
