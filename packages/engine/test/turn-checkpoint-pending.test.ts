import { afterEach, describe, expect, test } from 'bun:test';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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

  test('a range-change reset reports pending paths too (PR #49 round 3, R5)', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    editInTurn(store, root, 't1', 'b.txt', 'b2\n');
    interruptedAttempt(store, root, ['b.txt'], ['a.txt']);
    // The checkpoint range gained a turn since the attempt started.
    editInTurn(store, root, 't2', 'c.txt', 'c\n');
    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt', 'b.txt']);
  });

  test('an open attempt whose only target manifest became unreadable is retired (outside-diff)', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    interruptedAttempt(store, root, ['a.txt']);
    const manifestFile = store['findManifestFile'](root, THREAD, 't1') as string;
    writeFileSync(manifestFile, '{not json', 'utf8');
    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.rewound).toBe(false);
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt']);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('v2\n');
    expect(store['loadRewindAttempt'](root, THREAD)).toBeNull();
    // Without an attempt the missing target is the plain no-checkpoint result.
    const again = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(again).toMatchObject({ rewound: false, turnsIncluded: 0 });
    expect(again.skippedReasons).toBeUndefined();
  });

  test('a reset whose journal cleanup fails still reports the reset and its paths (header gone)', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    editInTurn(store, root, 't1', 'b.txt', 'b2\n');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    interruptedAttempt(store, root, ['a.txt'], ['b.txt']);
    writeFileSync(join(root, 'a.txt'), 'user edit\n', 'utf8');
    // Only the journal unlink fails (the header unlink succeeds).
    let journalFails = true;
    const removeJournal = store['removeRewindJournal'].bind(store);
    store['removeRewindJournal'] = (r: string, t: string) => {
      if (journalFails) throw new Error('EBUSY');
      removeJournal(r, t);
    };

    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt', 'b.txt']);
    expect(store.hasOpenRewindAttempt(root, THREAD)).toBe(false);
    // A new attempt never publishes its header over the stale journal.
    expect(() =>
      store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root, scope: 'code' }),
    ).toThrow();
    expect(store.hasOpenRewindAttempt(root, THREAD)).toBe(false);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('user edit\n');
    journalFails = false;
    expect(
      store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root, scope: 'code' })
        .rewound,
    ).toBe(true);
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

describe('round 11: write-ahead journal produced by the restore loop', () => {
  type Attempt = { completedPaths: string[]; pendingPaths?: string[] };
  const journal = (store: TurnCheckpointStore, root: string): Attempt | null => {
    const loaded = store['loadRewindAttempt'](root, THREAD);
    return loaded && loaded !== 'unreadable' ? loaded : null;
  };

  test('a failed pending save prevents the restore', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    const append = store['appendRewindStep'].bind(store);
    store['appendRewindStep'] = (
      r: string,
      tid: string,
      op: 'pending' | 'done' | 'clear_pending',
      relPath: string,
      attemptId?: string,
    ) => {
      if (op === 'pending') throw new Error('disk full');
      append(r, tid, op, relPath, attemptId);
    };
    expect(() =>
      store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root, scope: 'code' }),
    ).toThrow('disk full');
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('v2\n');
  });

  test('a failed completion save after a real restore leaves the path pending', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    const append = store['appendRewindStep'].bind(store);
    store['appendRewindStep'] = (
      r: string,
      tid: string,
      op: 'pending' | 'done' | 'clear_pending',
      relPath: string,
      attemptId?: string,
    ) => {
      if (op === 'done') throw new Error('disk full');
      append(r, tid, op, relPath, attemptId);
    };
    expect(() =>
      store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root, scope: 'code' }),
    ).toThrow('disk full');
    // The file was restored, and the journal still records it as pending (outcome unrecorded).
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('v1\n');
    expect(journal(store, root)).toMatchObject({ completedPaths: [], pendingPaths: ['a.txt'] });

    // The retry verifies it at its snapshot and finishes.
    const retry = new TurnCheckpointStore().rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(retry.rewound).toBe(true);
    expect(journal(store, root)).toBeNull();
  });

  test('a reset reports the paths the cleared attempt already restored too', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    editInTurn(store, root, 't1', 'b.txt', 'b2\n');
    store['saveRewindAttempt'](root, {
      threadId: THREAD,
      targetTurnId: 't1',
      completedPaths: ['a.txt'],
      startedAt: 1,
      turnIds: ['t1'],
      pendingPaths: ['b.txt'],
    });
    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt', 'b.txt']);
  });

  test('a pending path that is now a link to a file with the saved digest is not at its snapshot', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    writeFileSync(join(root, 'copy.txt'), 'v1\n', 'utf8');
    rmSync(join(root, 'a.txt'));
    try {
      symlinkSync(join(root, 'copy.txt'), join(root, 'a.txt'));
    } catch {
      // File symlinks need a privilege on Windows without Developer Mode: nothing to check.
      return;
    }
    interruptedAttempt(store, root, ['a.txt']);
    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(lstatSync(join(root, 'a.txt')).isSymbolicLink()).toBe(true);
  });

  test('isAtSnapshot judges the recorded entry, not a final-entry link target', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    const snap = store.listTurnCheckpoints(THREAD, root)[0]?.files['a.txt'];
    if (!snap) throw new Error('expected a snapshot');
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    expect(store.isAtSnapshot(root, snap)).toBe(true);
    rmSync(join(root, 'a.txt'));
    mkdirSync(join(root, 'a.txt'));
    expect(store.isAtSnapshot(root, snap)).toBe(false);
  });

  test('discardPreEdit removes exactly the capture-time key', () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'a\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b\n', 'utf8');
    const a = store.capturePreEditDetailed({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      filePath: join(root, 'a.txt'),
    });
    store.capturePreEdit({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      filePath: join(root, 'b.txt'),
    });
    expect(a.created).toBe(true);
    expect(
      store.discardPreEdit({
        threadId: THREAD,
        turnId: 't1',
        worktreeRoot: root,
        relativePath: a.snapshot.relativePath,
      }),
    ).toBe(true);
    expect(Object.keys(store.listTurnCheckpoints(THREAD, root)[0]?.files ?? {})).toEqual(['b.txt']);
  });
});

test.skipIf(process.platform === 'win32')(
  'preserves literal backslashes in POSIX snapshot keys instead of rewriting them as directories',
  () => {
    const root = makeRoot();
    const store = new TurnCheckpointStore();
    const name = 'dir\\notes.txt ';
    const file = join(root, name);
    writeFileSync(file, 'v1\n', 'utf8');
    const captured = store.capturePreEditDetailed({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      filePath: file,
    });
    expect(captured.snapshot.relativePath).toBe(name);
    writeFileSync(file, 'v2\n', 'utf8');
    const res = store.rewindTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('v1\n');
  },
);
