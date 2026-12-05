import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TurnCheckpointStore } from '../src/checkpoints/turn-checkpoint-store';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'usagii-ckpt-legacy-'));
  tempDirs.push(root);
  return root;
}

/** A store writing where pre-rename builds did: `<root>/.uraura/checkpoints`. */
function legacyStore(root: string): TurnCheckpointStore {
  return new TurnCheckpointStore({ storageDir: join(root, '.uraura', 'checkpoints') });
}

/** Captures `relPath` for `(thread, turn)` and then writes `next` into it (the "edit"). */
function editInTurn(
  store: TurnCheckpointStore,
  root: string,
  turnId: string,
  relPath: string,
  next: string,
): void {
  const filePath = join(root, relPath);
  store.capturePreEdit({ threadId: 'thread-1', turnId, worktreeRoot: root, filePath });
  writeFileSync(filePath, next, 'utf8');
}

function listFilesRecursive(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
}

describe('TurnCheckpointStore legacy .uraura/checkpoints read fallback', () => {
  test('rewinds a turn recorded only under the pre-rename .uraura/checkpoints', () => {
    const root = makeRoot();
    writeFileSync(join(root, 'a.ts'), 'v1\n', 'utf8');
    editInTurn(legacyStore(root), root, 'turn-old', 'a.ts', 'v2\n');
    editInTurn(legacyStore(root), root, 'turn-old', 'new.ts', 'created\n');
    expect(existsSync(join(root, '.usagii'))).toBe(false);

    const store = new TurnCheckpointStore();
    expect(store.hasTurnCheckpoint('thread-1', 'turn-old', root)).toBe(true);
    expect(store.listTurnCheckpoints('thread-1', root).map((m) => m.turnId)).toEqual(['turn-old']);

    const res = store.rewindTurn({ threadId: 'thread-1', turnId: 'turn-old', worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(res.restoredFiles).toEqual(['a.ts']);
    expect(res.removedFiles).toEqual(['new.ts']);
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('v1\n');
    expect(existsSync(join(root, 'new.ts'))).toBe(false);
    // Reads never create the new tree.
    expect(existsSync(join(root, '.usagii'))).toBe(false);
  });

  test('rewindFromTurn spans a mix of legacy and new turns; new writes go only to .usagii', async () => {
    const root = makeRoot();
    writeFileSync(join(root, 'a.ts'), 'v1\n', 'utf8');
    editInTurn(legacyStore(root), root, 'turn-1', 'a.ts', 'v2\n');
    const legacyBefore = listFilesRecursive(join(root, '.uraura'));
    await Bun.sleep(5);

    const store = new TurnCheckpointStore();
    editInTurn(store, root, 'turn-2', 'a.ts', 'v3\n');
    editInTurn(store, root, 'turn-2', 'b.ts', 'b\n');

    expect(listFilesRecursive(join(root, '.uraura'))).toEqual(legacyBefore);
    expect(
      existsSync(join(root, '.usagii', 'checkpoints', 'turns', 'thread-1', 'turn-2.json')),
    ).toBe(true);
    expect(store.listTurnCheckpoints('thread-1', root).map((m) => m.turnId)).toEqual([
      'turn-1',
      'turn-2',
    ]);

    // Rewinding the newer turn alone restores its own pre-edit bytes (v2) from .usagii.
    const fromNew = store.rewindFromTurn({
      threadId: 'thread-1',
      turnId: 'turn-2',
      worktreeRoot: root,
    });
    expect(fromNew.turnsIncluded).toBe(1);
    expect(fromNew.rewound).toBe(true);
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('v2\n');
    expect(existsSync(join(root, 'b.ts'))).toBe(false);

    // Re-apply turn 2, then rewind from the legacy turn: earliest snapshot (legacy blob) wins.
    writeFileSync(join(root, 'a.ts'), 'v3\n', 'utf8');
    writeFileSync(join(root, 'b.ts'), 'b\n', 'utf8');
    const fromOld = store.rewindFromTurn({
      threadId: 'thread-1',
      turnId: 'turn-1',
      worktreeRoot: root,
    });
    expect(fromOld.turnsIncluded).toBe(2);
    expect(fromOld.rewound).toBe(true);
    expect(fromOld.skippedFiles).toEqual([]);
    expect([...fromOld.restoredFiles].sort()).toEqual(['a.ts']);
    expect(fromOld.removedFiles).toEqual(['b.ts']);
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('v1\n');
    expect(existsSync(join(root, 'b.ts'))).toBe(false);
  });

  test('a turn present in both trees is read from .usagii', () => {
    const root = makeRoot();
    writeFileSync(join(root, 'a.ts'), 'legacy-pre\n', 'utf8');
    editInTurn(legacyStore(root), root, 'turn-1', 'a.ts', 'x\n');
    writeFileSync(join(root, 'a.ts'), 'current-pre\n', 'utf8');
    editInTurn(
      new TurnCheckpointStore({ storageDir: join(root, '.usagii', 'checkpoints') }),
      root,
      'turn-1',
      'a.ts',
      'y\n',
    );

    const store = new TurnCheckpointStore();
    expect(store.listTurnCheckpoints('thread-1', root)).toHaveLength(1);
    store.rewindTurn({ threadId: 'thread-1', turnId: 'turn-1', worktreeRoot: root });
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('current-pre\n');
  });

  test('continuing a legacy turn writes the merged manifest to .usagii and still restores legacy blobs', () => {
    const root = makeRoot();
    writeFileSync(join(root, 'a.ts'), 'a1\n', 'utf8');
    writeFileSync(join(root, 'b.ts'), 'b1\n', 'utf8');
    editInTurn(legacyStore(root), root, 'turn-1', 'a.ts', 'a2\n');

    const store = new TurnCheckpointStore();
    // First-touch is preserved across the location change: a.ts keeps its legacy snapshot.
    editInTurn(store, root, 'turn-1', 'a.ts', 'a3\n');
    editInTurn(store, root, 'turn-1', 'b.ts', 'b2\n');
    const merged = JSON.parse(
      readFileSync(
        join(root, '.usagii', 'checkpoints', 'turns', 'thread-1', 'turn-1.json'),
        'utf8',
      ),
    ) as { files: Record<string, unknown> };
    expect(Object.keys(merged.files).sort()).toEqual(['a.ts', 'b.ts']);

    const res = store.rewindTurn({ threadId: 'thread-1', turnId: 'turn-1', worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('a1\n');
    expect(readFileSync(join(root, 'b.ts'), 'utf8')).toBe('b1\n');
  });

  test('an explicit storageDir has no legacy fallback', () => {
    const root = makeRoot();
    writeFileSync(join(root, 'a.ts'), 'v1\n', 'utf8');
    editInTurn(legacyStore(root), root, 'turn-old', 'a.ts', 'v2\n');

    const store = new TurnCheckpointStore({ storageDir: join(root, 'custom') });
    expect(store.hasTurnCheckpoint('thread-1', 'turn-old', root)).toBe(false);
    expect(store.listTurnCheckpoints('thread-1', root)).toEqual([]);
    expect(
      store.rewindTurn({ threadId: 'thread-1', turnId: 'turn-old', worktreeRoot: root }).rewound,
    ).toBe(false);
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('v2\n');
  });
});
