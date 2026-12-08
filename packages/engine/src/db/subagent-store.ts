import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import {
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  inferSubagentRoleKind,
  type SubagentFileClaim,
  type SubagentOrchestrationSettings,
  type SubagentProfile,
  type SubagentRunState,
  subagentOrchestrationSettingsSchema,
  subagentProfileSchema,
  subagentRunStateSchema,
} from '@usagii/shared';
import type { SqliteWorkerClient } from './worker-client';

/** Another active run on the same thread already holds `filePath`. */
export class SubagentFileClaimConflictError extends Error {
  readonly code = 'file_claim_conflict' as const;
  readonly filePath: string;
  readonly conflictingRunId: string;

  constructor(filePath: string, conflictingRunId: string) {
    super(`File "${filePath}" is already claimed by active subagent run "${conflictingRunId}"`);
    this.name = 'SubagentFileClaimConflictError';
    this.filePath = filePath;
    this.conflictingRunId = conflictingRunId;
  }
}

/** A claim path that is absolute, escapes the worktree, or names no file. */
export class SubagentClaimPathError extends Error {
  readonly filePath: string;

  constructor(filePath: string) {
    super(`Invalid subagent file claim path: ${filePath}`);
    this.name = 'SubagentClaimPathError';
    this.filePath = filePath;
  }
}

/**
 * Canonical claim key for a worktree-relative path, so one file always maps to one key:
 * `\\` -> `/`, `.`/`..`/`//` segments resolved, and case folded (Windows and macOS file systems
 * are case-insensitive; folding everywhere may over-block two Linux files that differ only by
 * case, which is the safe direction for a lock). Absolute paths (`/x`, `C:\\x`, `\\\\server`) and
 * paths that escape the worktree throw {@link SubagentClaimPathError}.
 */
export function normalizeClaimPath(filePath: string): string {
  const slashed = filePath.trim().replaceAll('\\', '/');
  if (!slashed || slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) {
    throw new SubagentClaimPathError(filePath);
  }
  const normalized = posix.normalize(slashed).replace(/\/+$/, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new SubagentClaimPathError(filePath);
  }
  return normalized.toLowerCase();
}

export interface SubagentStore {
  upsertProfile(profile: SubagentProfile): SubagentProfile;
  getProfile(profileId: string): SubagentProfile | null;
  listProfiles(): SubagentProfile[];
  deleteProfile(profileId: string): boolean;
  saveRun(state: SubagentRunState): void;
  getRun(runId: string): SubagentRunState | null;
  listRunsByThread(parentThreadId: string, parentTurnId?: string): SubagentRunState[];
  acquireFileClaims(input: {
    readonly runId: string;
    readonly parentThreadId: string;
    readonly filePaths: readonly string[];
  }): SubagentFileClaim[];
  releaseFileClaims(runId: string): number;
  listFileClaims(parentThreadId: string): SubagentFileClaim[];
  /**
   * Drops every claim. Call once at engine start: claims belong to in-process runs, so any claim
   * that survived a crash or kill is orphaned and would otherwise block that thread forever.
   */
  releaseAllFileClaims(): number;
  /** Deletes a thread's runs and claims (thread deletion). */
  deleteThreadData(parentThreadId: string): { readonly runs: number; readonly claims: number };
  /** Retention: deletes finished runs whose `finished_at` is older than `olderThanMs` ago. */
  pruneFinishedRuns(olderThanMs: number): number;
  /** Reads orchestration settings (`subagent_settings` + `subagent_profiles`), flagging defaults. */
  getSettings(): {
    readonly settings: SubagentOrchestrationSettings;
    readonly isDefault: boolean;
  };
  /** Atomically persists `enabled` / `maxConcurrency` (v25 row) and replaces `subagent_profiles`. */
  saveSettings(settings: SubagentOrchestrationSettings): SubagentOrchestrationSettings;
}

/** Sync or async subagent store contract accepted by `SubagentOrchestrator` (direct SQLite or `SqliteWorkerClient`). */
export type SubagentStoreLike = {
  readonly [K in keyof SubagentStore]: (
    ...args: Parameters<SubagentStore[K]>
  ) => ReturnType<SubagentStore[K]> | Promise<ReturnType<SubagentStore[K]>>;
};

/**
 * @primitive SubagentStore
 * @invariants
 * - Operates on SQLite WAL STRICT tables `subagent_profiles`, `subagent_runs`, and `subagent_file_claims` (migration v23).
 * - `acquireFileClaims` runs atomically inside `BEGIN IMMEDIATE` and throws `SubagentFileClaimConflictError` before writing if any requested path is held by another active run on the same `parentThreadId`.
 * - `saveRun` persists terminal snapshots once on completion/failure/cancellation rather than per-step during execution.
 * - Claim keys are canonical (`normalizeClaimPath`: slashes, `.`/`..` resolved, case-folded); absolute or escaping paths are rejected.
 * - Claims are process-scoped: `releaseAllFileClaims` at engine start clears orphans left by a crash. `deleteThreadData` and `pruneFinishedRuns` bound growth (no FKs to threads, so the thread-delete path must call `deleteThreadData`).
 * - `getSettings` / `listProfiles` never throw on a corrupt `profile_json` row: it is skipped with a `console.warn` naming only the row id (never its content). If every stored row is corrupt, `getSettings` returns the default profiles with `isDefault: false` (`isDefault` is true only when nothing was ever stored).
 * @consumers `SubagentOrchestrator`, `StepTracker`, `DurableChatService` (`subagents.settings.get`), `packages/engine/test/subagents.test.ts`, `packages/engine/test/subagent-settings-persistence.test.ts`
 */
export function createSubagentStore(db: Database, now: () => number = Date.now): SubagentStore {
  const upsertProfileStmt = db.query(`
    INSERT INTO subagent_profiles (
      profile_id, name, role, role_kind, harness_id, provider_id, model_id, workspace_mode, profile_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(profile_id) DO UPDATE SET
      name = excluded.name,
      role = excluded.role,
      role_kind = excluded.role_kind,
      harness_id = excluded.harness_id,
      provider_id = excluded.provider_id,
      model_id = excluded.model_id,
      workspace_mode = excluded.workspace_mode,
      profile_json = excluded.profile_json,
      updated_at = excluded.updated_at
  `);

  const getProfileStmt = db.query<{ profile_json: string }, [string]>(
    'SELECT profile_json FROM subagent_profiles WHERE profile_id = ?',
  );
  const listProfilesStmt = db.query<{ profile_id: string; profile_json: string }, []>(
    'SELECT profile_id, profile_json FROM subagent_profiles ORDER BY profile_id ASC',
  );
  const deleteProfileStmt = db.query('DELETE FROM subagent_profiles WHERE profile_id = ?');
  const deleteAllProfilesStmt = db.query('DELETE FROM subagent_profiles');
  const getSettingsRowStmt = db.query<{ enabled: number; max_concurrency: number }, []>(
    'SELECT enabled, max_concurrency FROM subagent_settings WHERE id = 1',
  );
  const upsertSettingsRowStmt = db.query(`
    INSERT INTO subagent_settings (id, enabled, max_concurrency, updated_at)
    VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      enabled = excluded.enabled,
      max_concurrency = excluded.max_concurrency,
      updated_at = excluded.updated_at
  `);

  /**
   * Parses stored `profile_json` rows, skipping (and warning about, by row id only) any row that
   * is not valid JSON or fails `subagentProfileSchema`, so one corrupt row cannot break every
   * settings read or engine startup.
   */
  const parseStoredProfiles = (
    rows: readonly { readonly profile_id: string; readonly profile_json: string }[],
  ): SubagentProfile[] => {
    const profiles: SubagentProfile[] = [];
    for (const row of rows) {
      let raw: unknown;
      try {
        raw = JSON.parse(row.profile_json);
      } catch {
        raw = undefined;
      }
      const parsed = subagentProfileSchema.safeParse(raw);
      if (parsed.success) {
        profiles.push(parsed.data);
      } else {
        console.warn(`[subagent-store] skipping corrupt subagent_profiles row "${row.profile_id}"`);
      }
    }
    return profiles;
  };

  const cloneDefaultProfiles = (): SubagentProfile[] =>
    DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles.map((p) => ({
      ...p,
      ...(p.toolPolicies ? { toolPolicies: { ...p.toolPolicies } } : {}),
    }));

  const upsertRunStmt = db.query(`
    INSERT INTO subagent_runs (
      run_id, parent_thread_id, parent_turn_id, profile_id, role_kind, execution_mode,
      status, current_step, total_steps, steps_json, return_envelope, started_at, finished_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(run_id) DO UPDATE SET
      status = excluded.status,
      current_step = excluded.current_step,
      total_steps = excluded.total_steps,
      steps_json = excluded.steps_json,
      return_envelope = excluded.return_envelope,
      finished_at = excluded.finished_at
  `);

  interface RunRow {
    run_id: string;
    parent_thread_id: string;
    parent_turn_id: string;
    profile_id: string;
    role_kind: string;
    execution_mode: string;
    status: string;
    current_step: number;
    total_steps: number;
    steps_json: string;
    return_envelope: string | null;
    started_at: number;
    finished_at: number | null;
  }

  const getRunStmt = db.query<RunRow, [string]>('SELECT * FROM subagent_runs WHERE run_id = ?');
  const listRunsByThreadStmt = db.query<RunRow, [string]>(
    'SELECT * FROM subagent_runs WHERE parent_thread_id = ? ORDER BY started_at ASC, run_id ASC',
  );
  const listRunsByTurnStmt = db.query<RunRow, [string, string]>(
    'SELECT * FROM subagent_runs WHERE parent_thread_id = ? AND parent_turn_id = ? ORDER BY started_at ASC, run_id ASC',
  );

  const insertClaimStmt = db.query(
    'INSERT INTO subagent_file_claims (claim_id, run_id, parent_thread_id, file_path, acquired_at) VALUES (?, ?, ?, ?, ?)',
  );
  const deleteClaimsByRunStmt = db.query('DELETE FROM subagent_file_claims WHERE run_id = ?');
  const deleteAllClaimsStmt = db.query('DELETE FROM subagent_file_claims');
  const deleteClaimsByThreadStmt = db.query(
    'DELETE FROM subagent_file_claims WHERE parent_thread_id = ?',
  );
  const deleteRunsByThreadStmt = db.query('DELETE FROM subagent_runs WHERE parent_thread_id = ?');
  const pruneFinishedRunsStmt = db.query(
    'DELETE FROM subagent_runs WHERE finished_at IS NOT NULL AND finished_at < ?',
  );
  const listClaimsByThreadStmt = db.query<
    {
      claim_id: string;
      run_id: string;
      parent_thread_id: string;
      file_path: string;
      acquired_at: number;
    },
    [string]
  >(
    'SELECT claim_id, run_id, parent_thread_id, file_path, acquired_at FROM subagent_file_claims WHERE parent_thread_id = ? ORDER BY acquired_at ASC, file_path ASC',
  );

  const hydrateRun = (row: RunRow): SubagentRunState =>
    subagentRunStateSchema.parse({
      runId: row.run_id,
      profileId: row.profile_id,
      roleKind: row.role_kind,
      parentThreadId: row.parent_thread_id,
      parentTurnId: row.parent_turn_id,
      executionMode: row.execution_mode,
      status: row.status,
      currentStep: row.current_step,
      totalSteps: row.total_steps,
      steps: JSON.parse(row.steps_json) as unknown,
      ...(row.return_envelope !== null ? { returnEnvelope: row.return_envelope } : {}),
      startedAt: row.started_at,
      ...(row.finished_at !== null ? { finishedAt: row.finished_at } : {}),
    });

  return {
    upsertProfile(rawProfile) {
      const profile = subagentProfileSchema.parse(rawProfile);
      const roleKind = inferSubagentRoleKind(profile);
      upsertProfileStmt.run(
        profile.id,
        profile.name,
        profile.role,
        roleKind,
        profile.harnessId,
        profile.providerId,
        profile.modelId,
        profile.workspaceMode,
        JSON.stringify(profile),
        now(),
      );
      return profile;
    },

    getProfile(profileId) {
      const row = getProfileStmt.get(profileId);
      if (!row) return null;
      return subagentProfileSchema.parse(JSON.parse(row.profile_json) as unknown);
    },

    listProfiles() {
      return parseStoredProfiles(listProfilesStmt.all());
    },

    deleteProfile(profileId) {
      const result = deleteProfileStmt.run(profileId);
      return result.changes > 0;
    },

    saveRun(rawState) {
      const state = subagentRunStateSchema.parse(rawState);
      const ts = now();
      upsertRunStmt.run(
        state.runId,
        state.parentThreadId ?? 'unbound-thread',
        state.parentTurnId ?? 'unbound-turn',
        state.profileId,
        state.roleKind ?? 'explore',
        state.executionMode ?? 'in_process',
        state.status,
        state.currentStep,
        state.totalSteps,
        JSON.stringify(state.steps),
        state.returnEnvelope ?? null,
        state.startedAt ?? ts,
        state.finishedAt ?? (state.status === 'running' || state.status === 'pending' ? null : ts),
      );
    },

    getRun(runId) {
      const row = getRunStmt.get(runId);
      return row ? hydrateRun(row) : null;
    },

    listRunsByThread(parentThreadId, parentTurnId) {
      const rows =
        parentTurnId !== undefined
          ? listRunsByTurnStmt.all(parentThreadId, parentTurnId)
          : listRunsByThreadStmt.all(parentThreadId);
      return rows.map(hydrateRun);
    },

    acquireFileClaims({ runId, parentThreadId, filePaths }) {
      // Throws SubagentClaimPathError before touching the database.
      const normalized = [...new Set(filePaths.map(normalizeClaimPath))];
      if (normalized.length === 0) return [];
      const ts = now();
      const acquired: SubagentFileClaim[] = [];
      db.run('BEGIN IMMEDIATE');
      try {
        const threadClaims = listClaimsByThreadStmt.all(parentThreadId);
        for (const filePath of normalized) {
          let exactSelf: (typeof threadClaims)[number] | undefined;
          for (const existing of threadClaims) {
            const overlaps =
              existing.file_path === filePath ||
              existing.file_path.startsWith(`${filePath}/`) ||
              filePath.startsWith(`${existing.file_path}/`);
            if (!overlaps) continue;
            if (existing.run_id !== runId) {
              throw new SubagentFileClaimConflictError(filePath, existing.run_id);
            }
            if (existing.file_path === filePath) {
              exactSelf = existing;
            }
          }
          if (exactSelf) {
            acquired.push({
              claimId: exactSelf.claim_id,
              runId,
              parentThreadId,
              filePath,
              acquiredAt: exactSelf.acquired_at,
            });
            continue;
          }
          const claimId = `claim-${randomUUID()}`;
          insertClaimStmt.run(claimId, runId, parentThreadId, filePath, ts);
          const inserted = {
            claim_id: claimId,
            run_id: runId,
            parent_thread_id: parentThreadId,
            file_path: filePath,
            acquired_at: ts,
          };
          threadClaims.push(inserted);
          acquired.push({
            claimId,
            runId,
            parentThreadId,
            filePath,
            acquiredAt: ts,
          });
        }
        db.run('COMMIT');
        return acquired;
      } catch (err) {
        db.run('ROLLBACK');
        throw err;
      }
    },

    releaseFileClaims(runId) {
      const result = deleteClaimsByRunStmt.run(runId);
      return result.changes;
    },

    releaseAllFileClaims() {
      return deleteAllClaimsStmt.run().changes;
    },

    deleteThreadData(parentThreadId) {
      db.run('BEGIN IMMEDIATE');
      try {
        const claims = deleteClaimsByThreadStmt.run(parentThreadId).changes;
        const runs = deleteRunsByThreadStmt.run(parentThreadId).changes;
        db.run('COMMIT');
        return { runs, claims };
      } catch (err) {
        db.run('ROLLBACK');
        throw err;
      }
    },

    pruneFinishedRuns(olderThanMs) {
      return pruneFinishedRunsStmt.run(now() - Math.max(0, olderThanMs)).changes;
    },

    listFileClaims(parentThreadId) {
      return listClaimsByThreadStmt.all(parentThreadId).map((row) => ({
        claimId: row.claim_id,
        runId: row.run_id,
        parentThreadId: row.parent_thread_id,
        filePath: row.file_path,
        acquiredAt: row.acquired_at,
      }));
    },

    getSettings() {
      const row = getSettingsRowStmt.get();
      const profileRows = listProfilesStmt.all();
      const storedProfiles = parseStoredProfiles(profileRows);
      // `isDefault` means "nothing was ever stored" (it invites the UI's one-time legacy import),
      // so rows that exist but are all corrupt fall back to default profiles with isDefault=false.
      if (!row && profileRows.length === 0) {
        return {
          settings: {
            enableSubagents: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.enableSubagents,
            maxConcurrency: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.maxConcurrency,
            profiles: cloneDefaultProfiles(),
          },
          isDefault: true,
        };
      }
      return {
        settings: subagentOrchestrationSettingsSchema.parse({
          // SQL column stays `enabled` (v26); the wire/schema name is `enableSubagents`.
          enableSubagents: row
            ? row.enabled === 1
            : DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.enableSubagents,
          maxConcurrency:
            row?.max_concurrency ?? DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.maxConcurrency,
          profiles: storedProfiles.length > 0 ? storedProfiles : cloneDefaultProfiles(),
        }),
        isDefault: false,
      };
    },

    saveSettings(rawSettings) {
      const parsed = subagentOrchestrationSettingsSchema.parse(rawSettings);
      const ts = now();
      db.run('BEGIN IMMEDIATE');
      try {
        upsertSettingsRowStmt.run(parsed.enableSubagents ? 1 : 0, parsed.maxConcurrency, ts);
        deleteAllProfilesStmt.run();
        for (const profile of parsed.profiles) {
          const roleKind = inferSubagentRoleKind(profile);
          upsertProfileStmt.run(
            profile.id,
            profile.name,
            profile.role,
            roleKind,
            profile.harnessId,
            profile.providerId,
            profile.modelId,
            profile.workspaceMode,
            JSON.stringify(profile),
            ts,
          );
        }
        db.run('COMMIT');
        return parsed;
      } catch (err) {
        db.run('ROLLBACK');
        throw err;
      }
    },
  };
}

function rehydrateClaimError(err: unknown): never {
  if (err && typeof err === 'object') {
    const rec = err as {
      readonly code?: unknown;
      readonly filePath?: unknown;
      readonly conflictingRunId?: unknown;
    };
    if (
      rec.code === 'file_claim_conflict' &&
      typeof rec.filePath === 'string' &&
      typeof rec.conflictingRunId === 'string'
    ) {
      throw new SubagentFileClaimConflictError(rec.filePath, rec.conflictingRunId);
    }
    if (rec.code === 'invalid_claim_path' && typeof rec.filePath === 'string') {
      throw new SubagentClaimPathError(rec.filePath);
    }
  }
  throw err;
}

/**
 * @primitive createWorkerSubagentStore
 * @invariants Routes every subagent profile/run/claim SQLite operation through the engine's single
 * serialized `SqliteWorkerClient` (`subagentOp`) so no second SQLite handle contends for write
 * locks, while rehydrating `SubagentFileClaimConflictError` and `SubagentClaimPathError` instances
 * across the worker boundary.
 * @consumers `main.ts`, `SubagentOrchestrator`, `DurableChatService`, `packages/engine/test/subagent-worker-store.test.ts`
 */
export function createWorkerSubagentStore(
  worker: Pick<SqliteWorkerClient, 'subagentOp'>,
): SubagentStoreLike {
  return {
    upsertProfile: (profile) => worker.subagentOp<SubagentProfile>('upsertProfile', profile),
    getProfile: (profileId) =>
      worker.subagentOp<SubagentProfile | null>('getProfile', { profileId }),
    listProfiles: () => worker.subagentOp<SubagentProfile[]>('listProfiles'),
    deleteProfile: (profileId) => worker.subagentOp<boolean>('deleteProfile', { profileId }),
    saveRun: (state) => worker.subagentOp<void>('saveRun', state),
    getRun: (runId) => worker.subagentOp<SubagentRunState | null>('getRun', { runId }),
    listRunsByThread: (parentThreadId, parentTurnId) =>
      worker.subagentOp<SubagentRunState[]>('listRunsByThread', {
        parentThreadId,
        ...(parentTurnId ? { parentTurnId } : {}),
      }),
    acquireFileClaims: async (input) => {
      try {
        return await worker.subagentOp<SubagentFileClaim[]>('acquireFileClaims', input);
      } catch (err) {
        rehydrateClaimError(err);
      }
    },
    releaseFileClaims: (runId) => worker.subagentOp<number>('releaseFileClaims', { runId }),
    listFileClaims: (parentThreadId) =>
      worker.subagentOp<SubagentFileClaim[]>('listFileClaims', { parentThreadId }),
    releaseAllFileClaims: () => worker.subagentOp<number>('releaseAllFileClaims'),
    deleteThreadData: (parentThreadId) =>
      worker.subagentOp<{ readonly runs: number; readonly claims: number }>('deleteThreadData', {
        parentThreadId,
      }),
    pruneFinishedRuns: (olderThanMs) =>
      worker.subagentOp<number>('pruneFinishedRuns', { olderThanMs }),
    getSettings: () =>
      worker.subagentOp<{
        readonly settings: SubagentOrchestrationSettings;
        readonly isDefault: boolean;
      }>('getSettings'),
    saveSettings: (settings) =>
      worker.subagentOp<SubagentOrchestrationSettings>('saveSettings', settings),
  };
}
