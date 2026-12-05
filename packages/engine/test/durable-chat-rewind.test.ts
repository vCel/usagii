import { describe, expect, test } from 'bun:test';
import type { DiskBlobStore } from '../src/blobs/disk-store';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import { DurableChatService } from '../src/turns/durable-chat';

describe('DurableChatService rewind without a known worktree root', () => {
  function makeChat(): DurableChatService {
    // Construct with no `defaultWorktreeRoot`. The rewind wrappers never touch the
    // worker or blob store, so lean stubs keep this test free of real SQLite I/O.
    return new DurableChatService({
      worker: {} as SqliteWorkerClient,
      blobStore: {} as DiskBlobStore,
      principalId: 'principal-rewind',
      profileId: 'profile-rewind',
    });
  }

  test('hasTurnCheckpoint returns false without consulting the checkpoint store', () => {
    const chat = makeChat();
    const store = chat.getCheckpointStore();
    (store as unknown as { hasTurnCheckpoint: () => boolean }).hasTurnCheckpoint = () => {
      throw new Error('store must not be consulted without a worktree root');
    };
    expect(chat.hasTurnCheckpoint('thread-1', 'turn-1')).toBe(false);
  });

  test('rewindTurn returns a no-op result without consulting the checkpoint store', () => {
    const chat = makeChat();
    const store = chat.getCheckpointStore();
    (store as unknown as { rewindTurn: () => unknown }).rewindTurn = () => {
      throw new Error('store must not be consulted without a worktree root');
    };
    expect(chat.rewindTurn({ threadId: 'thread-1', turnId: 'turn-1' })).toEqual({
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
    });
  });

  test('rewindFromTurn returns a no-op result carrying the resolved scope', () => {
    const chat = makeChat();
    const store = chat.getCheckpointStore();
    (store as unknown as { rewindFromTurn: () => unknown }).rewindFromTurn = () => {
      throw new Error('store must not be consulted without a worktree root');
    };
    expect(chat.rewindFromTurn({ threadId: 'thread-1', turnId: 'turn-1' })).toEqual({
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      scope: 'both',
      turnsIncluded: 0,
    });
    expect(chat.rewindFromTurn({ threadId: 'thread-1', turnId: 'turn-1', scope: 'code' })).toEqual({
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      scope: 'code',
      turnsIncluded: 0,
    });
  });
});
