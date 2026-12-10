import type { Database } from 'bun:sqlite';
import { AppearanceStoreError, SqliteAppearanceStore } from '../theme/store';
import { type AcpStore, createAcpStore } from './acp-store';
import { type AutomationStore, createAutomationStore } from './automation-store';
import { type BrowserTabsStore, createBrowserTabsStore } from './browser-tabs-store';
import {
  type CheckpointStore,
  createCheckpointStore,
  isCheckpointStoreMethod,
} from './checkpoint-store';
import { type ContextStore, createContextStore } from './context-store';
import { DbError } from './errors';
import { SqliteEventJournal } from './event-journal';
import { createExtensibilityStore, type ExtensibilityStore } from './extensibility-store';
import { createInstalledToolsStore, type InstalledToolsStore } from './installed-tools-store';
import { openProfileDb } from './open';
import { createParallelStore, type ParallelStore } from './parallel-store';
import { createProjectSettingsStore, type ProjectSettingsStore } from './project-settings-store';
import { createProjectStore, type ProjectStore } from './project-store';
import { createProviderStore, type ProviderStore } from './provider-store';
import {
  createSubagentStore,
  SubagentClaimPathError,
  SubagentFileClaimConflictError,
  type SubagentStore,
} from './subagent-store';
import { createThreadOpsStore, type ThreadOpsStore } from './thread-ops-store';
import { createTurnStore, type TurnStorePort } from './turn-store';
import { createUsageRailStore, type UsageRailStore } from './usage-rail-store';
import type { WorkerReply, WorkerRequest } from './worker-client';

// Bun types the worker-side handlers through Worker rather than the global self type.
declare const self: Worker;

let db: Database | undefined;
let store: SqliteAppearanceStore | undefined;
let journal: SqliteEventJournal | undefined;
let turns: TurnStorePort | undefined;
let threadOps: ThreadOpsStore | undefined;
let acpOps: AcpStore | undefined;
let projectOps: ProjectStore | undefined;
let providerOps: ProviderStore | undefined;
let parallelOps: ParallelStore | undefined;
let extensibilityOps: ExtensibilityStore | undefined;
let automationOps: AutomationStore | undefined;
let browserTabsOps: BrowserTabsStore | undefined;
let contextOps: ContextStore | undefined;
let installedToolsOps: InstalledToolsStore | undefined;
let subagentOps: SubagentStore | undefined;
let usageRailOps: UsageRailStore | undefined;
let projectSettingsOps: ProjectSettingsStore | undefined;
let checkpointOps: CheckpointStore | undefined;

function closeProfile(): void {
  const current = db;
  db = undefined;
  store = undefined;
  journal = undefined;
  turns = undefined;
  threadOps = undefined;
  acpOps = undefined;
  projectOps = undefined;
  providerOps = undefined;
  parallelOps = undefined;
  extensibilityOps = undefined;
  automationOps = undefined;
  browserTabsOps = undefined;
  contextOps = undefined;
  installedToolsOps = undefined;
  subagentOps = undefined;
  usageRailOps = undefined;
  projectSettingsOps = undefined;
  checkpointOps = undefined;
  current?.close();
}

async function handle(request: WorkerRequest): Promise<WorkerReply> {
  const { op } = request;
  if (op === 'open') {
    closeProfile();
    const opened = openProfileDb(request.path);
    db = opened.db;
    store = new SqliteAppearanceStore(db);
    journal = new SqliteEventJournal(db, Date.now);
    turns = createTurnStore(db, Date.now);
    threadOps = createThreadOpsStore(db, Date.now);
    acpOps = createAcpStore(db, Date.now);
    projectOps = createProjectStore(db, Date.now);
    providerOps = createProviderStore(db, Date.now);
    parallelOps = createParallelStore(db, Date.now);
    extensibilityOps = createExtensibilityStore(db, Date.now);
    automationOps = createAutomationStore(db, Date.now);
    browserTabsOps = createBrowserTabsStore(db, Date.now);
    contextOps = createContextStore(db, Date.now);
    installedToolsOps = createInstalledToolsStore(db, Date.now);
    subagentOps = createSubagentStore(db, Date.now);
    usageRailOps = createUsageRailStore(db, Date.now);
    projectSettingsOps = createProjectSettingsStore(db, Date.now);
    checkpointOps = createCheckpointStore(db, Date.now);
    return { ok: true, op, journalMode: opened.journalMode, schemaVersion: opened.schemaVersion };
  }
  if (op === 'close') {
    closeProfile();
    return { ok: true, op };
  }
  if (
    !store ||
    !journal ||
    !turns ||
    !threadOps ||
    !acpOps ||
    !projectOps ||
    !providerOps ||
    !parallelOps ||
    !extensibilityOps ||
    !automationOps ||
    !browserTabsOps ||
    !contextOps ||
    !installedToolsOps ||
    !subagentOps ||
    !usageRailOps ||
    !projectSettingsOps ||
    !checkpointOps
  ) {
    return { ok: false, op, code: 'worker_failed', message: 'SQLite worker has no open profile' };
  }
  switch (op) {
    case 'getState':
      return { ok: true, op, state: store.getState() };
    case 'updateSettings':
      return { ok: true, op, state: store.updateSettings(request.settings) };
    case 'putTheme':
      return { ok: true, op, theme: store.putTheme(request.theme) };
    case 'deleteTheme':
      return { ok: true, op, state: store.deleteTheme(request.themeId) };
    case 'appendBatch':
      return {
        ok: true,
        op,
        receipt: await journal.appendBatch(request.input, request.boundPrincipalId),
      };
    case 'readPage':
      return {
        ok: true,
        op,
        rows: journal.readPage(request.threadId, request.afterSeq, request.limit),
      };
    case 'turnOp':
      return {
        ok: true,
        op,
        result: await (turns as unknown as Record<string, (input: unknown) => Promise<unknown>>)[
          request.method
        ]?.(request.input),
      };
    case 'threadOp':
      return {
        ok: true,
        op,
        result: (threadOps as unknown as Record<string, (input: unknown) => unknown>)[
          request.method
        ]?.(request.input),
      };
    case 'acpOp':
      return {
        ok: true,
        op,
        result: (acpOps as unknown as Record<string, (input: unknown) => unknown>)[
          request.method
        ]?.(request.input),
      };
    case 'projectOp':
      return {
        ok: true,
        op,
        result: (projectOps as unknown as Record<string, (input: unknown) => unknown>)[
          request.method
        ]?.(request.input),
      };
    case 'providerOp':
      return {
        ok: true,
        op,
        result: (providerOps as unknown as Record<string, (input: unknown) => unknown>)[
          request.method
        ]?.(request.input),
      };
    case 'parallelOp':
      return {
        ok: true,
        op,
        result: (parallelOps as unknown as Record<string, (input: unknown) => unknown>)[
          request.method
        ]?.(request.input),
      };
    case 'extensibilityOp':
      return {
        ok: true,
        op,
        result: (extensibilityOps as unknown as Record<string, (input: unknown) => unknown>)[
          request.method
        ]?.(request.input),
      };
    case 'automationOp':
      return {
        ok: true,
        op,
        result: (automationOps as unknown as Record<string, (input: unknown) => unknown>)[
          request.method
        ]?.(request.input),
      };
    case 'browserTabsOp':
      return {
        ok: true,
        op,
        result: (browserTabsOps as unknown as Record<string, (input: unknown) => unknown>)[
          request.method
        ]?.(request.input),
      };
    case 'contextOp':
      return {
        ok: true,
        op,
        result: (contextOps as unknown as Record<string, (input: unknown) => unknown>)[
          request.method
        ]?.(request.input),
      };
    case 'installedToolsOp': {
      switch (request.method) {
        case 'getTool':
          return {
            ok: true,
            op,
            result: installedToolsOps.getTool(request.input as { readonly toolId: string }),
          };
        case 'upsertTool':
          return {
            ok: true,
            op,
            result: installedToolsOps.upsertTool(
              request.input as Parameters<InstalledToolsStore['upsertTool']>[0],
            ),
          };
        default:
          throw new DbError('malformed', `Unsupported installedToolsOp method: ${request.method}`);
      }
    }
    case 'subagentOp': {
      switch (request.method) {
        case 'upsertProfile':
          return {
            ok: true,
            op,
            result: subagentOps.upsertProfile(
              request.input as Parameters<SubagentStore['upsertProfile']>[0],
            ),
          };
        case 'getProfile':
          return {
            ok: true,
            op,
            result: subagentOps.getProfile(
              (request.input as { readonly profileId: string }).profileId,
            ),
          };
        case 'listProfiles':
          return { ok: true, op, result: subagentOps.listProfiles() };
        case 'deleteProfile':
          return {
            ok: true,
            op,
            result: subagentOps.deleteProfile(
              (request.input as { readonly profileId: string }).profileId,
            ),
          };
        case 'saveRun':
          subagentOps.saveRun(request.input as Parameters<SubagentStore['saveRun']>[0]);
          return { ok: true, op, result: undefined };
        case 'getRun':
          return {
            ok: true,
            op,
            result: subagentOps.getRun((request.input as { readonly runId: string }).runId),
          };
        case 'listRunsByThread': {
          const args = request.input as {
            readonly parentThreadId: string;
            readonly parentTurnId?: string;
          };
          return {
            ok: true,
            op,
            result: subagentOps.listRunsByThread(args.parentThreadId, args.parentTurnId),
          };
        }
        case 'acquireFileClaims':
          return {
            ok: true,
            op,
            result: subagentOps.acquireFileClaims(
              request.input as Parameters<SubagentStore['acquireFileClaims']>[0],
            ),
          };
        case 'releaseFileClaims':
          return {
            ok: true,
            op,
            result: subagentOps.releaseFileClaims(
              (request.input as { readonly runId: string }).runId,
            ),
          };
        case 'listFileClaims':
          return {
            ok: true,
            op,
            result: subagentOps.listFileClaims(
              (request.input as { readonly parentThreadId: string }).parentThreadId,
            ),
          };
        case 'releaseAllFileClaims':
          return { ok: true, op, result: subagentOps.releaseAllFileClaims() };
        case 'deleteThreadData':
          return {
            ok: true,
            op,
            result: subagentOps.deleteThreadData(
              (request.input as { readonly parentThreadId: string }).parentThreadId,
            ),
          };
        case 'pruneFinishedRuns':
          return {
            ok: true,
            op,
            result: subagentOps.pruneFinishedRuns(
              (request.input as { readonly olderThanMs: number }).olderThanMs,
            ),
          };
        case 'getSettings':
          return {
            ok: true,
            op,
            result: subagentOps.getSettings(),
          };
        case 'saveSettings':
          return {
            ok: true,
            op,
            result: subagentOps.saveSettings(
              request.input as Parameters<SubagentStore['saveSettings']>[0],
            ),
          };
        default:
          throw new DbError('malformed', `Unsupported subagentOp method: ${request.method}`);
      }
    }
    case 'usageRailOp': {
      switch (request.method) {
        case 'getSettings':
          return { ok: true, op, result: usageRailOps.getSettings() };
        case 'saveSettings':
          return { ok: true, op, result: usageRailOps.saveSettings(request.input) };
        default:
          throw new DbError('malformed', `Unsupported usageRailOp method: ${request.method}`);
      }
    }
    case 'projectSettingsOp': {
      const input = request.input as Parameters<ProjectSettingsStore['saveSettings']>[0];
      switch (request.method) {
        case 'getSettings':
          return { ok: true, op, result: projectSettingsOps.getSettings(input) };
        case 'saveSettings':
          return { ok: true, op, result: projectSettingsOps.saveSettings(input) };
        default:
          throw new DbError('malformed', `Unsupported projectSettingsOp method: ${request.method}`);
      }
    }
    case 'checkpointOp': {
      if (!isCheckpointStoreMethod(request.method)) {
        throw new DbError('malformed', `Unsupported checkpointOp method: ${request.method}`);
      }
      const fn = checkpointOps[request.method] as (input: unknown) => unknown;
      return { ok: true, op, result: fn(request.input) };
    }
  }
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { op } = event.data;
  let reply: WorkerReply;
  try {
    reply = await handle(event.data);
  } catch (error) {
    if (error instanceof SubagentFileClaimConflictError) {
      reply = {
        ok: false,
        op,
        code: 'file_claim_conflict',
        message: error.message,
        filePath: error.filePath,
        conflictingRunId: error.conflictingRunId,
      };
    } else if (error instanceof SubagentClaimPathError) {
      reply = {
        ok: false,
        op,
        code: 'invalid_claim_path',
        message: error.message,
        filePath: error.filePath,
      };
    } else if (op === 'open' || op === 'close') {
      reply = {
        ok: false,
        op,
        code: error instanceof DbError ? error.code : 'worker_failed',
        message: error instanceof Error ? error.message : String(error),
      };
    } else if (
      op === 'appendBatch' ||
      op === 'readPage' ||
      op === 'turnOp' ||
      op === 'threadOp' ||
      op === 'acpOp' ||
      op === 'projectOp' ||
      op === 'providerOp' ||
      op === 'parallelOp' ||
      op === 'extensibilityOp' ||
      op === 'automationOp' ||
      op === 'browserTabsOp' ||
      op === 'contextOp' ||
      op === 'installedToolsOp' ||
      op === 'subagentOp' ||
      op === 'usageRailOp' ||
      op === 'projectSettingsOp' ||
      op === 'checkpointOp'
    ) {
      reply =
        error instanceof DbError
          ? { ok: false, op, code: error.code, message: error.message }
          : { ok: false, op, code: 'worker_failed', message: 'Journal operation failed' };
    } else if (error instanceof AppearanceStoreError) {
      reply = {
        ok: false,
        op,
        code: error.code,
        message:
          error.code === 'invalid_settings' ? 'Invalid appearance settings' : 'Invalid theme',
      };
    } else {
      reply = { ok: false, op, code: 'worker_failed', message: 'Appearance operation failed' };
    }
  }
  self.postMessage(reply);
};
