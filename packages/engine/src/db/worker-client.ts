import type {
  AppearanceSettings,
  AppearanceState,
  JournalBatchInput,
  ThemeSnapshot,
} from '@usagii/shared';
import type { AppearanceStoreErrorCode } from '../theme/store';
import { DbError, type DbErrorCode } from './errors';
import type { JournalAppendResult, JournalRow } from './event-journal';

declare const USAGII_STANDALONE: boolean;

/** Messages the host sends to the SQLite worker. */
export type WorkerRequest =
  | { op: 'open'; path: string }
  | { op: 'close' }
  | { op: 'getState' }
  | { op: 'updateSettings'; settings: AppearanceSettings }
  | { op: 'putTheme'; theme: ThemeSnapshot }
  | { op: 'deleteTheme'; themeId: string }
  | { op: 'appendBatch'; input: JournalBatchInput; boundPrincipalId: string }
  | { op: 'readPage'; threadId: string; afterSeq: string | null; limit: number }
  | { op: 'turnOp'; method: string; input: unknown }
  | { op: 'threadOp'; method: string; input: unknown }
  | { op: 'acpOp'; method: string; input: unknown }
  | { op: 'projectOp'; method: string; input: unknown }
  | { op: 'providerOp'; method: string; input: unknown }
  | { op: 'parallelOp'; method: string; input: unknown }
  | { op: 'extensibilityOp'; method: string; input: unknown }
  | { op: 'automationOp'; method: string; input: unknown }
  | { op: 'browserTabsOp'; method: string; input: unknown }
  | { op: 'contextOp'; method: string; input: unknown }
  | { op: 'installedToolsOp'; method: string; input: unknown }
  | { op: 'subagentOp'; method: string; input: unknown }
  | { op: 'usageRailOp'; method: string; input: unknown }
  | { op: 'projectSettingsOp'; method: string; input: unknown }
  | { op: 'checkpointOp'; method: string; input: unknown };

type WorkerSuccessReply =
  | ({ ok: true; op: 'open' } & OpenedInWorker)
  | { ok: true; op: 'close' }
  | { ok: true; op: 'getState'; state: AppearanceState }
  | { ok: true; op: 'updateSettings'; state: AppearanceState }
  | { ok: true; op: 'putTheme'; theme: ThemeSnapshot }
  | { ok: true; op: 'deleteTheme'; state: AppearanceState }
  | { ok: true; op: 'appendBatch'; receipt: JournalAppendResult }
  | { ok: true; op: 'readPage'; rows: JournalRow[] }
  | { ok: true; op: 'turnOp'; result: unknown }
  | { ok: true; op: 'threadOp'; result: unknown }
  | { ok: true; op: 'acpOp'; result: unknown }
  | { ok: true; op: 'projectOp'; result: unknown }
  | { ok: true; op: 'providerOp'; result: unknown }
  | { ok: true; op: 'parallelOp'; result: unknown }
  | { ok: true; op: 'extensibilityOp'; result: unknown }
  | { ok: true; op: 'automationOp'; result: unknown }
  | { ok: true; op: 'browserTabsOp'; result: unknown }
  | { ok: true; op: 'contextOp'; result: unknown }
  | { ok: true; op: 'installedToolsOp'; result: unknown }
  | { ok: true; op: 'subagentOp'; result: unknown }
  | { ok: true; op: 'usageRailOp'; result: unknown }
  | { ok: true; op: 'projectSettingsOp'; result: unknown }
  | { ok: true; op: 'checkpointOp'; result: unknown };

/** Replies from the SQLite worker. */
export type WorkerReply =
  | WorkerSuccessReply
  | {
      ok: false;
      op: WorkerRequest['op'];
      code: DbErrorCode | AppearanceStoreErrorCode | 'file_claim_conflict' | 'invalid_claim_path';
      message: string;
      filePath?: string;
      conflictingRunId?: string;
    };

/** Result of opening a profile database in the worker. */
export interface OpenedInWorker {
  journalMode: 'wal';
  schemaVersion: number;
}

function isReplyFor<Op extends WorkerRequest['op']>(
  reply: WorkerSuccessReply,
  op: Op,
): reply is Extract<WorkerSuccessReply, { op: Op }> {
  return reply.op === op;
}

/**
 * Owns one Bun Worker that holds the profile database, so SQLite work never runs on the
 * streaming loop (R5). Requests are serialized: one in flight at a time.
 * @primitive SqliteWorkerClient
 * @invariants
 * - Exactly one SQLite handle per profile lives in `sqlite-worker.ts`; engine services never open a
 *   second write handle, they call a typed `*Op` method here instead.
 * - Requests are queued FIFO with one in flight; a failed reply rejects that request only (with
 *   `DbError`, an `AppearanceStoreError`, or a coded `SubagentFileClaimConflictError` /
 *   `SubagentClaimPathError`) and never poisons later requests.
 * - After `close()` every request rejects with `worker_failed`; `close()` is idempotent.
 * @consumers `main.ts`, `DurableChatService`, `WorkspaceService`, `ProviderRegistryService`,
 * `ParallelFusionService`, `ContextService`, `BackgroundCompactor`, `ExtensibilityService`,
 * `AutomationService`, `BrowserTabsService`, `OptionalToolsService`, `createWorkerCacheBackend`,
 * `createWorkerSubagentStore` (`subagentOp`), `createWorkerUsageRailStore` (`usageRailOp`)
 */
export class SqliteWorkerClient {
  private readonly worker = new Worker(
    typeof USAGII_STANDALONE !== 'undefined' && USAGII_STANDALONE
      ? './db/sqlite-worker.ts'
      : new URL('./sqlite-worker.ts', import.meta.url),
  );
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  /** Opens (verifies and migrates) the database at `path` inside the worker. */
  async open(path: string): Promise<OpenedInWorker> {
    const reply = await this.request({ op: 'open', path });
    return { journalMode: reply.journalMode, schemaVersion: reply.schemaVersion };
  }

  /** Closes the database and terminates the worker. Safe to call twice. */
  async close(): Promise<void> {
    if (this.closed) return;
    const pending = this.request({ op: 'close' });
    this.closed = true;
    try {
      await pending;
    } finally {
      this.worker.terminate();
    }
  }

  /** Reads settings and imported snapshots from the open profile. */
  async getState(): Promise<AppearanceState> {
    return (await this.request({ op: 'getState' })).state;
  }

  /** Replaces the profile settings and returns the committed appearance state. */
  async updateSettings(settings: AppearanceSettings): Promise<AppearanceState> {
    return (await this.request({ op: 'updateSettings', settings })).state;
  }

  /** Upserts an imported theme and returns the committed snapshot. */
  async putTheme(theme: ThemeSnapshot): Promise<ThemeSnapshot> {
    return (await this.request({ op: 'putTheme', theme })).theme;
  }

  /** Deletes an imported theme and returns the committed appearance state. */
  async deleteTheme(themeId: string): Promise<AppearanceState> {
    return (await this.request({ op: 'deleteTheme', themeId })).state;
  }

  async appendBatch(
    input: JournalBatchInput,
    boundPrincipalId: string,
  ): Promise<JournalAppendResult> {
    return (await this.request({ op: 'appendBatch', input, boundPrincipalId })).receipt;
  }

  async readPage(threadId: string, afterSeq: string | null, limit: number): Promise<JournalRow[]> {
    return (await this.request({ op: 'readPage', threadId, afterSeq, limit })).rows;
  }

  /** Runs a checked durable turn-store operation through the serialized worker. */
  async turn<T>(method: string, input: unknown): Promise<T> {
    return (await this.request({ op: 'turnOp', method, input })).result as T;
  }

  /** Runs a checked SQLite thread-ops projection operation through the serialized worker. */
  async threadOp<T>(method: string, input: unknown): Promise<T> {
    return (await this.request({ op: 'threadOp', method, input })).result as T;
  }

  /** Runs a checked M3 ACP persistence operation through the serialized worker. */
  async acpOp<T>(method: string, input: unknown): Promise<T> {
    return (await this.request({ op: 'acpOp', method, input })).result as T;
  }

  /** Runs a checked M4 project catalog operation through the serialized worker. */
  async projectOp<T>(method: string, input: unknown): Promise<T> {
    return (await this.request({ op: 'projectOp', method, input })).result as T;
  }

  /** Runs a checked M6 provider/roster operation through the serialized worker. */
  async providerOp<T>(method: string, input?: unknown): Promise<T> {
    return (await this.request({ op: 'providerOp', method, input })).result as T;
  }

  /** Runs a checked M7 parallel/fusion/forge operation through the serialized worker. */
  async parallelOp<T>(method: string, input?: unknown): Promise<T> {
    return (await this.request({ op: 'parallelOp', method, input })).result as T;
  }

  /** Runs a checked M8 computer use, vault metadata, MCP, and plugin block operation through the worker. */
  async extensibilityOp<T>(method: string, input?: unknown): Promise<T> {
    return (await this.request({ op: 'extensibilityOp', method, input })).result as T;
  }

  /** Runs a checked M9 paired client, remote worker lease, workflow, schedule, and bridge operation through the worker. */
  async automationOp<T>(method: string, input?: unknown): Promise<T> {
    return (await this.request({ op: 'automationOp', method, input })).result as T;
  }

  /** Runs a checked M11 per-project browser tabs persistence operation through the worker. */
  async browserTabsOp<T>(method: string, input?: unknown): Promise<T> {
    return (await this.request({ op: 'browserTabsOp', method, input })).result as T;
  }

  /** Runs a checked Zero-Spike Context & Cache operation through the worker. */
  async contextOp<T>(method: string, input?: unknown): Promise<T> {
    return (await this.request({ op: 'contextOp', method, input })).result as T;
  }

  /** Runs an optional tool metadata query or update on `installed_tools` through the worker. */
  async installedToolsOp<T>(method: string, input?: unknown): Promise<T> {
    return (await this.request({ op: 'installedToolsOp', method, input })).result as T;
  }

  /**
   * Runs a checked subagent profile/run/claim/settings persistence operation through the serialized worker.
   * @primitive SqliteWorkerClient.subagentOp
   * @invariants `method` is one of the `SubagentStore` methods dispatched by `sqlite-worker.ts`
   * (`upsertProfile`, `getProfile`, `listProfiles`, `deleteProfile`, `saveRun`, `getRun`,
   * `listRunsByThread`, `acquireFileClaims`, `releaseFileClaims`, `listFileClaims`,
   * `releaseAllFileClaims`, `deleteThreadData`, `pruneFinishedRuns`, `getSettings`, `saveSettings`);
   * any other method rejects with `DbError('malformed')`. Claim failures reject with an
   * error whose `code` is `file_claim_conflict` (carrying `filePath` / `conflictingRunId`) or
   * `invalid_claim_path`.
   * Results are untyped at the boundary; `createWorkerSubagentStore` is the only typed wrapper.
   * @consumers `createWorkerSubagentStore` (`packages/engine/src/db/subagent-store.ts`), used by
   * `main.ts` / `DurableChatService` -> `SubagentOrchestrator`; `packages/engine/test/subagent-worker-store.test.ts`
   */
  async subagentOp<T>(method: string, input?: unknown): Promise<T> {
    return (await this.request({ op: 'subagentOp', method, input })).result as T;
  }

  /**
   * Runs a usage rail preferences operation (`getSettings`, `saveSettings`) through the serialized worker.
   * @primitive SqliteWorkerClient.usageRailOp
   * @invariants `method` is a `UsageRailStore` method dispatched by `sqlite-worker.ts`; any other
   * method rejects with `DbError('malformed')`. Results are untyped at the boundary;
   * `createWorkerUsageRailStore` is the only typed wrapper.
   * @consumers `createWorkerUsageRailStore` (`packages/engine/src/db/usage-rail-store.ts`)
   */
  async usageRailOp<T>(method: string, input?: unknown): Promise<T> {
    return (await this.request({ op: 'usageRailOp', method, input })).result as T;
  }

  /**
   * Runs a project settings operation (`getSettings`, `saveSettings`) through the serialized worker.
   * @primitive SqliteWorkerClient.projectSettingsOp
   * @invariants `method` is a `ProjectSettingsStore` method dispatched by `sqlite-worker.ts`; any
   * other method rejects with `DbError('malformed')`. `createWorkerProjectSettingsStore` is the only
   * typed wrapper.
   * @consumers `createWorkerProjectSettingsStore` (`packages/engine/src/db/project-settings-store.ts`)
   */
  async projectSettingsOp<T>(method: string, input?: unknown): Promise<T> {
    return (await this.request({ op: 'projectSettingsOp', method, input })).result as T;
  }

  /**
   * Runs a per-turn checkpoint operation (`CheckpointStore` method) through the serialized worker.
   * @primitive SqliteWorkerClient.checkpointOp
   * @invariants `method` must be a `CheckpointStore` method (`isCheckpointStoreMethod`); any other
   * method rejects with `DbError('malformed')`. Blob bytes cross the boundary as `Uint8Array`.
   * @consumers `createWorkerCheckpointStore` (`packages/engine/src/db/checkpoint-store.ts`)
   */
  async checkpointOp<T>(method: string, input?: unknown): Promise<T> {
    return (await this.request({ op: 'checkpointOp', method, input })).result as T;
  }

  private request<Op extends WorkerRequest['op']>(
    request: WorkerRequest & { op: Op },
  ): Promise<Extract<WorkerSuccessReply, { op: Op }>> {
    if (this.closed) {
      return Promise.reject(new DbError('worker_failed', 'SQLite worker is closed'));
    }
    const next = this.queue
      .then(
        () =>
          new Promise<WorkerReply>((resolve, reject) => {
            this.worker.onmessage = (event: MessageEvent<WorkerReply>) => resolve(event.data);
            this.worker.onerror = (event) => reject(new DbError('worker_failed', event.message));
            this.worker.postMessage(request);
          }),
      )
      .then((reply) => {
        if (reply.ok && isReplyFor(reply, request.op)) return reply;
        if (!reply.ok && reply.op === request.op) {
          if (reply.code === 'invalid_settings' || reply.code === 'invalid_theme') {
            throw Object.assign(new Error(reply.message), {
              name: 'AppearanceStoreError',
              code: reply.code,
            });
          }
          if (reply.code === 'file_claim_conflict' || reply.code === 'invalid_claim_path') {
            throw Object.assign(new Error(reply.message), {
              name:
                reply.code === 'file_claim_conflict'
                  ? 'SubagentFileClaimConflictError'
                  : 'SubagentClaimPathError',
              code: reply.code,
              filePath: reply.filePath,
              conflictingRunId: reply.conflictingRunId,
            });
          }
          throw new DbError(reply.code, reply.message);
        }
        throw new DbError('worker_failed', 'unexpected worker reply');
      });
    this.queue = next.catch(() => undefined);
    return next;
  }
}
