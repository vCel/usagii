import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_SUBAGENT_PROFILES,
  inferSubagentRoleKind,
  type SubagentProfile,
} from '@usagii/shared';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import {
  createSubagentStore,
  normalizeClaimPath,
  SubagentClaimPathError,
  SubagentFileClaimConflictError,
} from '../src/db/subagent-store';
import { StepTracker } from '../src/orchestrator/step-tracker';
import {
  SubagentOrchestrator,
  SubagentOrchestratorError,
  sanitizeSubagentToolPolicies,
} from '../src/orchestrator/subagent-orchestrator';

function makeDb() {
  const db = new Database(':memory:', { strict: true });
  runMigrations(db, MIGRATIONS);
  return db;
}

function profile(id: 'explore' | 'implement' | 'review' | 'verify'): SubagentProfile {
  const found = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === id);
  if (!found) throw new Error(`Missing default profile ${id}`);
  return found;
}

const BASE = {
  task: 'task',
  stepLabels: ['Step'],
  staticInstructions: 'AGENTS.md',
  parentThreadId: 'thread-g',
  parentTurnId: 'turn-g',
} as const;

describe('Write-worker guard', () => {
  test('a write worker without claims or a store is refused before it starts', async () => {
    const db = makeDb();
    try {
      let ran = false;
      const worker = async () => {
        ran = true;
        return 'x';
      };
      const noStore = new SubagentOrchestrator({});
      await expect(
        noStore.executeRun({
          ...BASE,
          profile: profile('implement'),
          claimFilePaths: ['a.ts'],
          prepareWorktree: async (id) => `wt-${id}`,
          worker,
        }),
      ).rejects.toMatchObject({ code: 'write_guard_required' });

      const orchestrator = new SubagentOrchestrator({
        store: createSubagentStore(db),
      });
      await expect(
        orchestrator.executeRun({
          ...BASE,
          profile: profile('implement'),
          prepareWorktree: async (id) => `wt-${id}`,
          worker,
        }),
      ).rejects.toMatchObject({ code: 'write_guard_required' });
      // `implement` asks for worktree isolation, so the hook is required too.
      await expect(
        orchestrator.executeRun({
          ...BASE,
          profile: profile('implement'),
          claimFilePaths: ['a.ts'],
          worker,
        }),
      ).rejects.toBeInstanceOf(SubagentOrchestratorError);
      expect(ran).toBe(false);

      // Refusals released their reservations: a guarded run still gets a slot.
      const ok = await orchestrator.executeRun({
        ...BASE,
        profile: profile('implement'),
        claimFilePaths: ['a.ts'],
        prepareWorktree: async (id) => `wt-${id}`,
        worker,
      });
      expect(ok.state.status).toBe('completed');
      expect(ran).toBe(true);
    } finally {
      db.close();
    }
  });

  test('read-only explore workers need no claims', async () => {
    const res = await new SubagentOrchestrator().executeRun({
      ...BASE,
      profile: profile('explore'),
      worker: async () => 'read',
    });
    expect(res.state.status).toBe('completed');
  });
});

describe('Abort keeps claims until the worker settles', () => {
  test('a worker slow to stop still holds its files; they free once it settles', async () => {
    const db = makeDb();
    try {
      const store = createSubagentStore(db);
      const orchestrator = new SubagentOrchestrator({ store });
      const started = Promise.withResolvers<void>();
      const stop = Promise.withResolvers<void>();
      const run = orchestrator.executeRun({
        ...BASE,
        runId: 'run-slow-stop',
        profile: profile('implement'),
        claimFilePaths: ['src/a.ts'],
        prepareWorktree: async (id) => `wt-${id}`,
        worker: async () => {
          started.resolve();
          await stop.promise; // ignores the abort signal for a while
          return 'late';
        },
      });
      await started.promise;
      expect(await orchestrator.abortRun('run-slow-stop')).toBe(true);
      expect(store.listFileClaims('thread-g').map((c) => c.filePath)).toEqual(['src/a.ts']);
      expect(() =>
        store.acquireFileClaims({
          runId: 'other',
          parentThreadId: 'thread-g',
          filePaths: ['src/a.ts'],
        }),
      ).toThrow(SubagentFileClaimConflictError);

      stop.resolve();
      expect((await run).state.status).toBe('cancelled');
      expect(store.listFileClaims('thread-g')).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('Terminal flush is never lost', () => {
  test('a throwing live-update listener does not skip the SQLite flush', async () => {
    const db = makeDb();
    try {
      const store = createSubagentStore(db);
      const orchestrator = new SubagentOrchestrator({
        store,
        onSubagentUpdate: (state) => {
          if (state.status === 'completed') throw new Error('IPC down');
        },
      });
      const res = await orchestrator.executeRun({
        ...BASE,
        runId: 'run-ipc-down',
        profile: profile('explore'),
        worker: async () => 'done',
      });
      expect(res.state.status).toBe('completed');
      expect(store.getRun('run-ipc-down')?.status).toBe('completed');
    } finally {
      db.close();
    }
  });

  test('a failed save is reported, and the run still completes', async () => {
    const db = makeDb();
    try {
      const store = createSubagentStore(db);
      const failingStore = {
        ...store,
        saveRun: () => {
          throw new Error('disk full');
        },
      };
      const errors: unknown[] = [];
      const res = await new SubagentOrchestrator({
        store: failingStore,
        onPersistError: (err) => errors.push(err),
      }).executeRun({ ...BASE, profile: profile('explore'), worker: async () => 'done' });
      expect(res.state.status).toBe('completed');
      expect(errors).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  test('StepTracker persists before emitting', () => {
    const order: string[] = [];
    const tracker = new StepTracker({
      runId: 'r',
      profileId: 'p',
      profileName: 'P',
      stepLabels: ['a'],
      onEmit: (s) => {
        if (s.status === 'completed') order.push('emit');
      },
      onFlushTerminal: () => order.push('flush'),
    });
    tracker.complete('ok');
    expect(order).toEqual(['flush', 'emit']);
  });
});

describe('Claim paths', () => {
  test('one file maps to one key', () => {
    expect(normalizeClaimPath('SRC\\a.ts')).toBe('src/a.ts');
    expect(normalizeClaimPath('./src//b/../a.ts')).toBe('src/a.ts');
    expect(normalizeClaimPath(' src/dir/ ')).toBe('src/dir');
  });

  test('absolute or escaping paths are rejected', () => {
    for (const bad of [
      '../secret',
      'src/../../x',
      '/etc/passwd',
      'C:\\repo\\a.ts',
      '\\\\server\\share',
      '',
      '.',
    ]) {
      expect(() => normalizeClaimPath(bad)).toThrow(SubagentClaimPathError);
    }
  });

  test('case and dot variants of the same file conflict', () => {
    const db = makeDb();
    try {
      const store = createSubagentStore(db);
      store.acquireFileClaims({ runId: 'r1', parentThreadId: 't', filePaths: ['src/a.ts'] });
      for (const variant of ['SRC/A.ts', 'src/../src/a.ts', './src//a.ts']) {
        expect(() =>
          store.acquireFileClaims({ runId: 'r2', parentThreadId: 't', filePaths: [variant] }),
        ).toThrow(SubagentFileClaimConflictError);
      }
    } finally {
      db.close();
    }
  });

  test('directory-prefix and child file claims conflict across runs', () => {
    const db = makeDb();
    try {
      const store = createSubagentStore(db);
      store.acquireFileClaims({ runId: 'r1', parentThreadId: 't', filePaths: ['src/foo'] });
      expect(() =>
        store.acquireFileClaims({
          runId: 'r2',
          parentThreadId: 't',
          filePaths: ['src/foo/bar.ts'],
        }),
      ).toThrow(SubagentFileClaimConflictError);
      // Sibling prefix (`src/foobar.ts`) must not conflict with `src/foo`.
      expect(() =>
        store.acquireFileClaims({ runId: 'r2', parentThreadId: 't', filePaths: ['src/foobar.ts'] }),
      ).not.toThrow();

      // Reverse direction: existing file claim blocks parent directory claim.
      expect(() =>
        store.acquireFileClaims({ runId: 'r3', parentThreadId: 't', filePaths: ['src'] }),
      ).toThrow(SubagentFileClaimConflictError);
    } finally {
      db.close();
    }
  });
});

describe('Claim and run lifecycle', () => {
  test('a new orchestrator sweeps claims orphaned by a crash (opt-out available)', () => {
    const db = makeDb();
    try {
      const store = createSubagentStore(db);
      store.acquireFileClaims({ runId: 'dead', parentThreadId: 't', filePaths: ['a.ts'] });
      expect(new SubagentOrchestrator({ store, releaseOrphanedClaims: false })).toBeDefined();
      expect(store.listFileClaims('t')).toHaveLength(1);
      expect(new SubagentOrchestrator({ store })).toBeDefined();
      expect(store.listFileClaims('t')).toEqual([]);
    } finally {
      db.close();
    }
  });

  test('thread deletion and retention remove runs and claims', async () => {
    const db = makeDb();
    let now = 1_000;
    try {
      const store = createSubagentStore(db, () => now);
      const orchestrator = new SubagentOrchestrator({ store, now: () => now });
      await orchestrator.executeRun({
        ...BASE,
        runId: 'old',
        profile: profile('explore'),
        worker: async () => 'a',
      });
      store.acquireFileClaims({ runId: 'live', parentThreadId: 'thread-g', filePaths: ['b.ts'] });

      now = 100_000;
      expect(store.pruneFinishedRuns(50_000)).toBe(1);
      expect(store.getRun('old')).toBeNull();

      await orchestrator.executeRun({
        ...BASE,
        runId: 'new',
        profile: profile('explore'),
        worker: async () => 'b',
      });
      expect(store.deleteThreadData('thread-g')).toEqual({ runs: 1, claims: 1 });
      expect(store.listRunsByThread('thread-g')).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('Concurrency, depth and roles', () => {
  test('effective max parallel is maxConcurrency clamped to 1..4 (default 4)', () => {
    expect(new SubagentOrchestrator().getEffectiveMaxParallel()).toBe(4);
    expect(new SubagentOrchestrator({ maxConcurrency: 1 }).getEffectiveMaxParallel()).toBe(1);
    expect(new SubagentOrchestrator({ maxConcurrency: 3 }).getEffectiveMaxParallel()).toBe(3);
    expect(new SubagentOrchestrator({ maxConcurrency: 0 }).getEffectiveMaxParallel()).toBe(1);
    expect(new SubagentOrchestrator({ maxConcurrency: 9 }).getEffectiveMaxParallel()).toBe(4);
    const orchestrator = new SubagentOrchestrator();
    orchestrator.configureConcurrency({ maxConcurrency: 2 });
    expect(orchestrator.getEffectiveMaxParallel()).toBe(2);
  });

  test('maxConcurrency 1 runs strictly sequentially (second spawn rejected, not queued)', () => {
    const orchestrator = new SubagentOrchestrator({ maxConcurrency: 1 });
    orchestrator.planRun({ profile: profile('explore'), staticInstructions: 'AGENTS.md' });
    expect(() => orchestrator.assertSpawnAllowed(1)).toThrow(
      expect.objectContaining({ code: 'max_parallel_exceeded' }),
    );
  });

  test('a run started with its own planRun reservation does not double-count', async () => {
    const orchestrator = new SubagentOrchestrator({ maxConcurrency: 2 });
    const plan = orchestrator.planRun({
      profile: profile('explore'),
      staticInstructions: 'AGENTS.md',
    });
    const gate = Promise.withResolvers<void>();
    const run = orchestrator.executeRun({
      ...BASE,
      profile: profile('explore'),
      reservationId: plan.reservationId,
      worker: async () => {
        await gate.promise;
        return 'x';
      },
    });
    await Bun.sleep(0);
    // One run active, its reservation consumed: a second slot is still free.
    expect(() => orchestrator.assertSpawnAllowed(1)).not.toThrow();
    gate.resolve();
    await run;
  });

  test('spawn_subagent aliases never reach a child', () => {
    expect(
      sanitizeSubagentToolPolicies({
        read_file: 'allow',
        spawn_subagent: 'allow',
        'spawn-subagent': 'allow',
        Spawn_Sub_Agent: 'ask',
        mcp__orchestrator__spawn_subagent: 'allow',
        'subagent.spawn': 'inherit',
        Task: 'allow',
        Agent: 'allow',
        grep: 'deny',
      }),
    ).toEqual({ read_file: 'allow', grep: 'deny' });
  });

  test('role inference prefers write roles and is shared with storage', () => {
    const base = { workspaceMode: 'inherit' as const, roleKind: undefined };
    expect(inferSubagentRoleKind({ ...base, name: 'Implement and test X', role: 'r' })).toBe(
      'implement',
    );
    expect(inferSubagentRoleKind({ ...base, name: 'Test runner', role: 'runs tests' })).toBe(
      'verify',
    );
    expect(
      inferSubagentRoleKind({
        workspaceMode: 'read_only',
        name: 'Code review',
        role: 'r',
        roleKind: undefined,
      }),
    ).toBe('review');
    expect(
      inferSubagentRoleKind({
        workspaceMode: 'read_only',
        name: 'Scout',
        role: 'r',
        roleKind: undefined,
      }),
    ).toBe('explore');
  });
});
