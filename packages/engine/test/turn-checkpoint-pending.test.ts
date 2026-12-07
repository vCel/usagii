import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TurnCheckpointStore } from '../src/checkpoints/turn-checkpoint-store';

const THREAD = 'thread-1';
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'usagii-ckpt-pending-'));
  tempDirs.push(root);
  return root;
}

function editInTurn(
  store: TurnCheckpointStore,
  root: string,
  turnId: string,
  rel: string,
  next: string,
) {
  const filePath = join(root, rel);
  store.capturePreEdit({ threadId: THREAD, turnId, worktreeRoot: root, filePath });
  writeFileSync(filePath, next, 'utf8');
}

/** Writes the attempt file an interrupted `rewindFromTurn` leaves behind (pending, not done). */
function interruptedAttempt(
  store: TurnCheckpointStore,
  root: string,
  pending: string[],
  completed: string[] = [],
): void {
  store['saveRewindAttempt'](root, {
    threadId: THREAD,
    targetTurnId: 't1',
    completedPaths: completed,
    startedAt: 1,
    turnIds: ['t1'],
    pendingPaths: pending,
  });
}

describe('legacy rewind write-ahead pending paths', () => {
  test('an interrupted path the user edited since resets the attempt without writing', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    interruptedAttempt(store, root, ['a.txt']);
    writeFileSync(join(root, 'a.txt'), 'user edit\n', 'utf8');

    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.rewound).toBe(false);
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt']);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('user edit\n');

    // The attempt is gone: the next request runs fresh.
    const fresh = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(fresh.rewound).toBe(true);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('v1\n');
  });

  test('a reset lists the paths the attempt already restored, which lose their retry protection', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    editInTurn(store, root, 't1', 'b.txt', 'b2\n');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    interruptedAttempt(store, root, ['a.txt'], ['b.txt']);
    writeFileSync(join(root, 'a.txt'), 'user edit\n', 'utf8');

    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt', 'b.txt']);
  });

  test('an interrupted path already at its snapshot counts as done and the rest continues', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    editInTurn(store, root, 't1', 'b.txt', 'b2\n');
    // The restore of a.txt landed, then the engine stopped before recording it.
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    interruptedAttempt(store, root, ['a.txt']);

    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.rewound).toBe(true);
    expect(res.restoredFiles).toEqual(['b.txt']);
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('b1\n');
  });

  test('a removed-file snapshot is verified by absence', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    editInTurn(store, root, 't1', 'new.txt', 'created\n');
    interruptedAttempt(store, root, ['new.txt']);
    // Re-created by the user after the interrupted removal: outcome unverifiable.
    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(readFileSync(join(root, 'new.txt'), 'utf8')).toBe('created\n');
  });
});
