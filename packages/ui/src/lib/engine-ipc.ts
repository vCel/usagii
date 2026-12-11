import {
  decodeMessage,
  encodeMessage,
  type Message,
  type MessagePartDescriptor,
  type PermissionLevel,
  PROTOCOL_VERSION,
  type ReasoningEffort,
  type SendQueueMode,
  type ThreadFilter,
} from '@usagii/shared';
import type { AppearanceSessionIpc } from './appearance-session';

export interface AttachedInfo {
  readonly pid: number;
  readonly engineVersion: string;
  readonly reattached: boolean;
  readonly pipeName: string;
}

export type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
export type ListenFn = (event: string, handler: (payload: unknown) => void) => Promise<() => void>;

export const GENUI_FRAME_EVENT = 'usagii:genui-frame';
/** Shell -> UI engine link state (`src-tauri/src/lib.rs` `ENGINE_STATUS_EVENT`). */
export const ENGINE_STATUS_EVENT = 'usagii:engine-status';
export type EngineLinkStatus = 'reconnecting' | 'online';

/**
 * Emitted by the Rust supervisor (`supervisor::ENGINE_RECONNECTED_EVENT`) when it re-establishes
 * the engine connection after a loss or restart; never for the first attach.
 */
export const ENGINE_RECONNECTED_EVENT = 'usagii:engine-reconnected';

/** How many recent `subagent.update` envelope ids `subscribeSubagent` remembers for dedupe. */
export const SUBAGENT_UPDATE_DEDUPE_WINDOW = 256;

/**
 * Bounded insertion-ordered id set: `add` returns `false` for an id already seen within the last
 * `capacity` distinct ids, and evicts the oldest id once full.
 */
export function createRecentIdSet(capacity: number): { add(id: string): boolean } {
  const ids = new Set<string>();
  return {
    add(id) {
      if (ids.has(id)) return false;
      ids.add(id);
      if (ids.size > capacity) {
        const oldest = ids.values().next().value;
        if (oldest !== undefined) ids.delete(oldest);
      }
      return true;
    },
  };
}

type MessageOf<T extends Message['type']> = Extract<Message, { type: T }>;
export type PayloadOf<T extends Message['type']> = MessageOf<T>['payload'];

/** Code-only failure: the engine's raw message is dropped so paths never reach UI state. */
export class AppearanceIpcError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`appearance request failed: ${code}`);
    this.name = 'AppearanceIpcError';
    this.code = code;
  }
}

export interface ChatSessionIpc {
  createThread(title: string): Promise<PayloadOf<'thread.accepted'>>;
  listThreads(cursor?: string | null, limit?: number): Promise<PayloadOf<'thread.list.result'>>;
  openThread(
    threadId: string,
    afterSeq?: string | null,
    limit?: number,
  ): Promise<PayloadOf<'thread.snapshot'>>;
  sendTurn(input: {
    readonly threadId: string;
    readonly prompt: string;
    readonly presetId: 'builder' | 'reviewer';
    readonly route: 'fake' | 'openrouter' | 'acp';
    readonly harnessId?: string | null;
    readonly parts?: readonly MessagePartDescriptor[];
    readonly modelId?: string;
    /** Custom endpoint (or openrouter) the model belongs to. */
    readonly providerId?: string;
    readonly effort?: ReasoningEffort;
    readonly permission?: PermissionLevel;
    readonly queueMode?: SendQueueMode;
    readonly renderMode?: 'auto' | 'cards' | 'text-only';
  }): Promise<PayloadOf<'thread.accepted'>>;
  stopTurn(threadId: string, turnId: string): Promise<PayloadOf<'thread.accepted'>>;
  retryTurn(threadId: string, turnId: string): Promise<PayloadOf<'thread.accepted'>>;
  getTurnDisplay(
    threadId: string,
    turnId: string,
    afterByte: number,
    afterThoughtByte?: number,
  ): Promise<PayloadOf<'turn.display'>>;
  archiveThread(threadId: string, archived: boolean): Promise<PayloadOf<'thread.accepted'>>;
  pinThread(threadId: string, pinned: boolean): Promise<PayloadOf<'thread.accepted'>>;
  setThreadFilter(filter: ThreadFilter): Promise<ThreadFilter>;
  getThreadFilter(): Promise<ThreadFilter>;
  searchThreads(text: string, limit?: number): Promise<PayloadOf<'search.result'>['hits']>;
  getMessageParts(
    threadId: string,
    turnId: string,
    afterOrdinal?: number,
  ): Promise<PayloadOf<'message.parts.result'>['parts']>;
  readAttachment(threadId: string, refId: string): Promise<PayloadOf<'attachment.result'>>;
  issueGrant(refId: string, scope?: 'read' | 'review'): Promise<PayloadOf<'attachment.result'>>;
  revokeGrant(refId: string): Promise<PayloadOf<'attachment.result'>>;
  getChecklist(threadId: string, turnId: string): Promise<PayloadOf<'checklist.result'>['items']>;
  toggleChecklist(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly itemId: string;
    readonly expectedRevision: number;
    readonly checked: boolean;
  }): Promise<
    | { readonly kind: 'accepted'; readonly payload: PayloadOf<'thread.accepted'> }
    | { readonly kind: 'stale'; readonly payload: PayloadOf<'checklist.stale'> }
  >;
  splitTurn(
    threadId: string,
    turnId: string,
    caretByte: number,
  ): Promise<PayloadOf<'turn.split.result'>>;
  putBlob(input: PayloadOf<'blob.put'>): Promise<PayloadOf<'blob.put.result'>>;
  getBlob(
    digest: string,
  ): Promise<Extract<PayloadOf<'blob.get.result'>, { contentBase64: string }>>;
  /** On-demand fetch of a large tool output stored as a text blob (`outputRef` digest). */
  getTextBlob?(
    digest: string,
  ): Promise<Extract<PayloadOf<'blob.get.result'>, { contentText: string }>>;
  listHarnesses(): Promise<PayloadOf<'harness.list.result'>['harnesses']>;
  upsertCustomHarness(
    input: PayloadOf<'harness.custom.upsert'>,
  ): Promise<PayloadOf<'harness.list.result'>['harnesses']>;
  setThreadWorktree(
    threadId: string,
    rootPath: string,
  ): Promise<PayloadOf<'thread.worktree.result'>>;
  switchHarness(input: PayloadOf<'harness.switch'>): Promise<PayloadOf<'harness.switched'>>;
  listApprovals(threadId: string): Promise<PayloadOf<'approval.list.result'>['pending']>;
  respondApproval(input: PayloadOf<'approval.respond'>): Promise<PayloadOf<'approval.resolved'>>;
  submitUiInteraction?(
    input: PayloadOf<'ui_interaction_submit'>,
  ): Promise<PayloadOf<'ui_action_result'>>;
  subscribeGenUi?(
    listener: (payload: PayloadOf<'ui_spec_patch'>, frameId?: string) => void,
  ): () => void;
  rewindTurn?(input: PayloadOf<'turn.rewind'>): Promise<PayloadOf<'turn.rewind.result'>>;
  rewindSymbol?(
    input: PayloadOf<'turn.rewind.symbol'>,
  ): Promise<PayloadOf<'turn.rewind.symbol.result'>>;
  /** Turn ids with captured pre-edit files (the only turns a rewind can restore). */
  listCheckpoints?(threadId: string): Promise<PayloadOf<'checkpoint.list.result'>>;
  listQueue?(threadId: string): Promise<PayloadOf<'queue.items'>>;
  cancelQueued?(threadId: string, itemId: string): Promise<PayloadOf<'queue.items'>>;
  promoteQueued?(threadId: string, itemId: string): Promise<PayloadOf<'queue.items'>>;
  subscribeQueue?(listener: (payload: PayloadOf<'queue.updated'>) => void): () => void;
  /** Engine crash/restart notifications from the shell watchdog. */
  subscribeEngineStatus?(listener: (status: EngineLinkStatus) => void): () => void;
  /** Queries the current shell watchdog link state so a reloaded UI never misses `"online"`. */
  getEngineStatus?(): Promise<EngineLinkStatus>;
}

export interface WorkspaceSessionIpc {
  importProject(rootPath: string, name?: string): Promise<PayloadOf<'project.list.result'>>;
  createProject?(input: PayloadOf<'project.create'>): Promise<PayloadOf<'project.list.result'>>;
  createProjectWorktree?(projectId: string): Promise<PayloadOf<'project.worktree.created'>>;
  listProjects(): Promise<PayloadOf<'project.list.result'>>;
  listExplorer(rootPath: string, relPath?: string): Promise<PayloadOf<'explorer.list.result'>>;
  readExplorerFile(rootPath: string, relPath: string): Promise<PayloadOf<'explorer.read.result'>>;
  getGitStatus(repoPath: string, distro?: string): Promise<PayloadOf<'git.status.result'>>;
  getGitDiff(input: PayloadOf<'git.diff'>): Promise<PayloadOf<'git.diff.result'>>;
  applyGitHunk(input: PayloadOf<'git.hunk.apply'>): Promise<PayloadOf<'git.mutation.result'>>;
  commitGit(input: PayloadOf<'git.commit'>): Promise<PayloadOf<'git.mutation.result'>>;
  getGitLog(input: PayloadOf<'git.log'>): Promise<PayloadOf<'git.log.result'>>;
  getGitBlame(input: PayloadOf<'git.blame'>): Promise<PayloadOf<'git.blame.result'>>;
  getGitBranches?(input: PayloadOf<'git.branches'>): Promise<PayloadOf<'git.branches.result'>>;
  gitBranchAction?(
    input: PayloadOf<'git.branch.action'>,
  ): Promise<PayloadOf<'git.mutation.result'>>;
  gitSync?(input: PayloadOf<'git.sync'>): Promise<PayloadOf<'git.mutation.result'>>;
  openTerminal(input: PayloadOf<'terminal.open'>): Promise<PayloadOf<'terminal.opened'>>;
  writeTerminal(terminalId: string, data: string): Promise<PayloadOf<'terminal.ack'>>;
  resizeTerminal(
    terminalId: string,
    cols: number,
    rows: number,
  ): Promise<PayloadOf<'terminal.ack'>>;
  readTerminal(terminalId: string, afterByte: number): Promise<PayloadOf<'terminal.output'>>;
  closeTerminal(terminalId: string): Promise<PayloadOf<'terminal.ack'>>;
  /** Shell profiles that can start on this machine. Optional: older/mock transports omit it. */
  listTerminalProfiles?(): Promise<PayloadOf<'terminal.profiles.result'>>;
  /** Desktop IDEs, editors, file explorers, and terminals detected on the host. */
  listExternalApps?(): Promise<PayloadOf<'workspace.apps.list.result'>>;
  /** Opens a contained workspace file or folder in a detected desktop app. */
  openExternal?(
    input: PayloadOf<'workspace.openExternal'>,
  ): Promise<PayloadOf<'workspace.openExternal.result'>>;
}

export interface ProviderSessionIpc {
  getProviderRoster(): Promise<PayloadOf<'provider.roster'>>;
  upsertProvider(input: PayloadOf<'provider.upsert'>): Promise<PayloadOf<'provider.upsert.result'>>;
  /** Persists only the `enabled` flag of a built-in or custom record; resolves to the saved record. */
  setProviderEnabled(
    providerId: string,
    enabled: boolean,
  ): Promise<PayloadOf<'provider.enable.result'>['provider']>;
  /** Updates assigned harnesses (`useWiths`) on any built-in or custom provider. */
  setProviderBindings?(
    providerId: string,
    useWiths: readonly string[],
  ): Promise<PayloadOf<'provider.bindings.set.result'>['provider']>;
  deleteProvider(providerId: string): Promise<PayloadOf<'provider.delete.result'>>;
  fetchProviderModels(providerId: string): Promise<PayloadOf<'provider.models.fetch.result'>>;
  /** Probes an endpoint URL for models before saving a custom provider. */
  probeProviderModels?(
    input: PayloadOf<'provider.models.probe'>,
  ): Promise<PayloadOf<'provider.models.probe.result'>>;
  /** Adds a custom model to any built-in or custom provider. */
  addProviderModel?(
    input: PayloadOf<'provider.model.add'>,
  ): Promise<PayloadOf<'provider.model.add.result'>>;
  /** Permanently removes a model from any built-in or custom provider. */
  removeProviderModel?(
    input: PayloadOf<'provider.model.remove'>,
  ): Promise<PayloadOf<'provider.model.remove.result'>>;
  updateProviderModel(
    input: PayloadOf<'provider.model.update'>,
  ): Promise<PayloadOf<'provider.model.update.result'>>;
  probeHarnesses(): Promise<PayloadOf<'harness.probe.result'>>;
  /** Sends a one-token request through the endpoint; the result never carries a key. */
  testProvider(providerId: string, modelId?: string): Promise<PayloadOf<'provider.test.result'>>;
  /**
   * Sends the given key to the dedicated provider_key_store Tauri command, which stores it in Credential Manager and
   * installs it in the engine. The key comes from a webview password field; the native masked prompt is not wired.
   */
  setProviderKey(providerId: string, key: string): Promise<boolean>;
  /** Deletes the stored key and drops it from the engine; resolves to whether one existed. */
  removeProviderKey(providerId: string): Promise<boolean>;
  /** Whether a key is stored in Credential Manager (never the key). */
  hasProviderKey(providerId: string): Promise<boolean>;
}

export interface ParallelSessionIpc {
  listParallel(): Promise<PayloadOf<'parallel.list.result'>>;
  fanoutParallel(input: PayloadOf<'parallel.fanout'>): Promise<PayloadOf<'parallel.fanout.result'>>;
  recordParallelCandidate(
    input: PayloadOf<'parallel.candidate.record'>,
  ): Promise<PayloadOf<'parallel.candidate.result'>>;
  generateWalkthrough(
    input: PayloadOf<'walkthrough.generate'>,
  ): Promise<PayloadOf<'walkthrough.result'>>;
  startFusion(input: PayloadOf<'fusion.start'>): Promise<PayloadOf<'fusion.result'>>;
  resolveFusion(input: PayloadOf<'fusion.resolve'>): Promise<PayloadOf<'fusion.result'>>;
  upsertForgeGrant(
    input: PayloadOf<'forge.grant.upsert'>,
  ): Promise<PayloadOf<'forge.grant.result'>>;
  runForgeAction(input: PayloadOf<'forge.action.run'>): Promise<PayloadOf<'forge.action.result'>>;
}

export interface ExtensibilitySessionIpc {
  listExtensibility(): Promise<PayloadOf<'extensibility.list.result'>>;
  upsertComputerUseGrant(
    input: PayloadOf<'computer_use.grant.upsert'>,
  ): Promise<PayloadOf<'computer_use.grant.result'>>;
  previewComputerUseAction(
    input: PayloadOf<'computer_use.action.preview'>,
  ): Promise<PayloadOf<'computer_use.action.result'>>;
  abortComputerUse(reason: string): Promise<PayloadOf<'computer_use.action.result'>>;
  createVaultRequest(
    input: PayloadOf<'vault.request.create'>,
  ): Promise<PayloadOf<'vault.request.result'>>;
  revokeVaultRequest(handleId: string): Promise<PayloadOf<'vault.request.result'>>;
  upsertMcpServer(input: PayloadOf<'mcp.server.upsert'>): Promise<PayloadOf<'mcp.server.result'>>;
  invokeMcpTool(input: PayloadOf<'mcp.tool.invoke'>): Promise<PayloadOf<'mcp.tool.result'>>;
  registerPlugin(input: PayloadOf<'plugin.register'>): Promise<PayloadOf<'plugin.result'>>;
  runPluginBlockAction(
    input: PayloadOf<'plugin.block.action'>,
  ): Promise<PayloadOf<'plugin.result'>>;
}

export interface AutomationSessionIpc {
  listAutomation(): Promise<PayloadOf<'automation.list.result'>>;
  pairClient(input: PayloadOf<'paired.client.pair'>): Promise<PayloadOf<'paired.client.result'>>;
  revokeClient(clientId: string): Promise<PayloadOf<'paired.client.result'>>;
  sendPairedCommand(
    input: PayloadOf<'paired.client.command'>,
  ): Promise<PayloadOf<'paired.client.command.result'>>;
  createWorkerLease(
    input: PayloadOf<'remote.worker.lease.create'>,
  ): Promise<PayloadOf<'remote.worker.result'>>;
  reconcileWorkerLease(
    input: PayloadOf<'remote.worker.reconcile'>,
  ): Promise<PayloadOf<'remote.worker.result'>>;
  upsertWorkflow(input: PayloadOf<'workflow.upsert'>): Promise<PayloadOf<'workflow.result'>>;
  startWorkflowRun(input: PayloadOf<'workflow.run.start'>): Promise<PayloadOf<'workflow.result'>>;
  upsertSchedule(input: PayloadOf<'schedule.upsert'>): Promise<PayloadOf<'schedule.result'>>;
  evaluateSchedules(input: PayloadOf<'schedule.evaluate'>): Promise<PayloadOf<'schedule.result'>>;
  upsertBridgeBinding(
    input: PayloadOf<'bridge.binding.upsert'>,
  ): Promise<PayloadOf<'bridge.result'>>;
  dispatchBridgeCommand(
    input: PayloadOf<'bridge.command.dispatch'>,
  ): Promise<PayloadOf<'bridge.result'>>;
}

/**
 * Shared skills listing and external project import (`skills.list`, `projects.importExternal`).
 * Future consumers: Settings → Skills view, onboarding import step, `$skill` autocomplete index.
 */
export interface SkillsImportSessionIpc {
  /** Deduplicated skills across user roots, plus `worktreeRoot`'s skill folders when given. */
  listSkills(input?: PayloadOf<'skills.list'>): Promise<PayloadOf<'skills.list.result'>>;
  /** Imports `~/.claude` and `~/.codex` projects and threads into the SQLite registry (idempotent). */
  importExternalProjects(): Promise<PayloadOf<'projects.importExternal.result'>>;
}

export interface QualificationSessionIpc {
  getQualificationStatus(): Promise<PayloadOf<'qualification.status.result'>>;
  createBackup(input: PayloadOf<'backup.create'>): Promise<PayloadOf<'backup.create.result'>>;
  restoreBackup(input: PayloadOf<'backup.restore'>): Promise<PayloadOf<'backup.restore.result'>>;
  stageUpdate(input: PayloadOf<'update.stage'>): Promise<PayloadOf<'update.result'>>;
  runBenchmark(input: PayloadOf<'benchmark.run'>): Promise<PayloadOf<'benchmark.result'>>;
}

export interface ContextSessionIpc {
  getContextSettings(): Promise<PayloadOf<'context.settings'>>;
  updateContextSettings(
    settings: PayloadOf<'context.settings.update'>['settings'],
  ): Promise<PayloadOf<'context.settings'>>;
  getContextStats(): Promise<PayloadOf<'context.stats'>>;
  clearContextCache(namespace?: string): Promise<PayloadOf<'context.stats'>>;
  preflightSwitch(
    input: PayloadOf<'context.switch.preflight'>,
  ): Promise<PayloadOf<'context.switch.preflight.result'>>;
  runCompaction(threadId: string): Promise<PayloadOf<'context.compact.result'>>;
}

export interface OptionalToolsSessionIpc {
  probeOptionalTool(toolId: string): Promise<PayloadOf<'tools.optional.state'>['tool']>;
  installOptionalTool(toolId: string): Promise<PayloadOf<'tools.optional.state'>['tool']>;
  getGatedBrowserToolSchemas(
    input: PayloadOf<'tools.optional.schemas.get'>,
  ): Promise<PayloadOf<'tools.optional.schemas'>['schemas']>;
}

export interface SubagentSessionIpc {
  listSubagents(threadId: string, turnId?: string): Promise<PayloadOf<'subagent.list.result'>>;
  abortSubagent(threadId: string, runId: string): Promise<PayloadOf<'subagent.abort.result'>>;
  getSubagentSettings(): Promise<PayloadOf<'subagents.settings.result'>>;
  setSubagentSettings(
    settings: PayloadOf<'subagents.settings.set'>['settings'],
  ): Promise<PayloadOf<'subagents.settings.result'>>;
  subscribeSubagent?(listener: (payload: PayloadOf<'subagent.update'>) => void): () => void;
  /** Runs `listener` each time the engine connection is re-established after a loss/restart. */
  onEngineReconnected?(listener: () => void): () => void;
}

/**
 * User-initiated subagent work: `/spawn:<role>` dispatch and the manual Sync Repo Agents flow
 * (`subagent.dispatch`, `subagents.repoAgents.scan` / `.import`). Scans happen only when called.
 */
export interface SubagentDispatchIpc {
  dispatchSubagent(
    threadId: string,
    profileId: string,
    task: string,
  ): Promise<PayloadOf<'subagent.dispatch.result'>>;
  scanRepoAgents(input: {
    readonly threadId?: string;
    readonly includeForeign?: boolean;
  }): Promise<PayloadOf<'subagents.repoAgents.scan.result'>>;
  importRepoAgents(
    profiles: PayloadOf<'subagents.repoAgents.import'>['profiles'],
  ): Promise<PayloadOf<'subagents.settings.result'>>;
}

/** Activity-rail usage meter preferences (`usage.settings.*`, SQLite v27). Preferences only, no quota data. */
export interface UsageSettingsIpc {
  getUsageRailSettings(): Promise<PayloadOf<'usage.settings.result'>>;
  setUsageRailSettings(
    settings: PayloadOf<'usage.settings.set'>['settings'],
  ): Promise<PayloadOf<'usage.settings.result'>>;
}

/** Per-project settings (`project.settings.*`, SQLite v34): the `Stop` Auto-Verify gate config. */
export interface ProjectSettingsIpc {
  getProjectSettings(rootPath: string): Promise<PayloadOf<'project.settings.result'>>;
  setProjectSettings(
    rootPath: string,
    autoVerify: PayloadOf<'project.settings.set'>['autoVerify'],
  ): Promise<PayloadOf<'project.settings.result'>>;
}

export interface EngineIpc
  extends AppearanceSessionIpc,
    ChatSessionIpc,
    WorkspaceSessionIpc,
    ProviderSessionIpc,
    ParallelSessionIpc,
    ExtensibilitySessionIpc,
    AutomationSessionIpc,
    QualificationSessionIpc,
    SkillsImportSessionIpc,
    ContextSessionIpc,
    OptionalToolsSessionIpc,
    SubagentSessionIpc,
    SubagentDispatchIpc,
    UsageSettingsIpc,
    ProjectSettingsIpc {
  deleteTheme(themeId: string): Promise<PayloadOf<'appearance.state'>>;
  attach(): Promise<AttachedInfo>;
  detach(): Promise<void>;
  getStatus(id?: string): Promise<Message>;
  runFakeStream(
    streamId: string,
    seed: number,
    tokensPerSecond: number,
    maxTokens: number,
  ): Promise<Message[]>;
  quit(drainTimeoutMs?: number): Promise<void>;
}

/** Injecting `invoke` lets unit tests run without a WebView. */
export function createEngineIpc(invoke: InvokeFn, listen?: ListenFn): EngineIpc {
  let requestSeq = 0;

  async function sendAndDecode<Q extends Message['type']>(
    type: Q,
    payload: PayloadOf<Q>,
  ): Promise<Message> {
    requestSeq += 1;
    const id = `ui-req-${requestSeq}`;
    const rawJson = encodeMessage({ v: PROTOCOL_VERSION, id, type, payload } as Message);
    const reply = decodeMessage(await invoke('engine_send', { rawJson }));
    if (reply.id !== id) {
      throw new AppearanceIpcError('malformed');
    }
    if (reply.type === 'error') {
      throw new AppearanceIpcError(reply.payload.code);
    }
    return reply;
  }

  async function request<Q extends Message['type'], R extends Message['type']>(
    type: Q,
    payload: PayloadOf<Q>,
    replyType: R,
  ): Promise<PayloadOf<R>> {
    const reply = await sendAndDecode(type, payload);
    if (reply.type !== replyType) {
      throw new AppearanceIpcError('malformed');
    }
    return reply.payload as PayloadOf<R>;
  }

  return {
    getAppearance(): Promise<PayloadOf<'appearance.state'>> {
      return request('appearance.state.get', {}, 'appearance.state');
    },

    updateSettings(
      settings: PayloadOf<'appearance.settings.update'>['settings'],
    ): Promise<PayloadOf<'appearance.state'>> {
      return request('appearance.settings.update', { settings }, 'appearance.state');
    },

    async scanThemes(): Promise<PayloadOf<'theme.scan.result'>['entries']> {
      return (await request('theme.scan', {}, 'theme.scan.result')).entries;
    },

    async importTheme(
      importRequest: PayloadOf<'theme.import.file'>,
    ): Promise<PayloadOf<'theme.import.result'>['theme']> {
      return (await request('theme.import.file', importRequest, 'theme.import.result')).theme;
    },

    deleteTheme(themeId: string): Promise<PayloadOf<'appearance.state'>> {
      return request('theme.delete', { themeId } as PayloadOf<'theme.delete'>, 'appearance.state');
    },

    createThread(title: string): Promise<PayloadOf<'thread.accepted'>> {
      return request('thread.create', { title }, 'thread.accepted');
    },

    listThreads(
      cursor: string | null = null,
      limit = 64,
    ): Promise<PayloadOf<'thread.list.result'>> {
      return request('thread.list', { cursor, limit }, 'thread.list.result');
    },

    openThread(
      threadId: string,
      afterSeq: string | null = null,
      limit = 16,
    ): Promise<PayloadOf<'thread.snapshot'>> {
      return request('thread.open', { threadId, afterSeq, limit }, 'thread.snapshot');
    },

    sendTurn(input): Promise<PayloadOf<'thread.accepted'>> {
      return request(
        'thread.send',
        {
          threadId: input.threadId,
          prompt: input.prompt,
          presetId: input.presetId,
          route: input.route,
          ...(input.harnessId !== undefined ? { harnessId: input.harnessId } : {}),
          ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
          ...(input.providerId !== undefined ? { providerId: input.providerId } : {}),
          ...(input.effort !== undefined ? { effort: input.effort } : {}),
          ...(input.permission !== undefined ? { permission: input.permission } : {}),
          ...(input.renderMode !== undefined ? { renderMode: input.renderMode } : {}),
          ...(input.queueMode !== undefined ? { queueMode: input.queueMode } : {}),
          ...(input.parts && input.parts.length > 0 ? { parts: [...input.parts] } : {}),
        },
        'thread.accepted',
      );
    },

    stopTurn(threadId: string, turnId: string): Promise<PayloadOf<'thread.accepted'>> {
      return request('turn.stop', { threadId, turnId }, 'thread.accepted');
    },

    retryTurn(threadId: string, turnId: string): Promise<PayloadOf<'thread.accepted'>> {
      return request('turn.retry', { threadId, turnId }, 'thread.accepted');
    },

    getTurnDisplay(
      threadId: string,
      turnId: string,
      afterByte: number,
      afterThoughtByte?: number,
    ): Promise<PayloadOf<'turn.display'>> {
      return request(
        'turn.display.get',
        {
          threadId,
          turnId,
          afterByte,
          ...(afterThoughtByte !== undefined ? { afterThoughtByte } : {}),
        },
        'turn.display',
      );
    },

    archiveThread(threadId: string, archived: boolean): Promise<PayloadOf<'thread.accepted'>> {
      return request('thread.archive', { threadId, archived }, 'thread.accepted');
    },

    pinThread(threadId: string, pinned: boolean): Promise<PayloadOf<'thread.accepted'>> {
      return request('thread.pin', { threadId, pinned }, 'thread.accepted');
    },

    async setThreadFilter(filter: ThreadFilter): Promise<ThreadFilter> {
      return (await request('thread.filter.set', { filter }, 'thread.filter.result')).filter;
    },

    async getThreadFilter(): Promise<ThreadFilter> {
      return (await request('thread.filter.get', {}, 'thread.filter.result')).filter;
    },

    async searchThreads(text: string, limit = 20): Promise<PayloadOf<'search.result'>['hits']> {
      return (await request('search.query', { text, cursor: null, limit }, 'search.result')).hits;
    },

    async getMessageParts(
      threadId: string,
      turnId: string,
      afterOrdinal = 0,
    ): Promise<PayloadOf<'message.parts.result'>['parts']> {
      return (
        await request(
          'message.parts.get',
          { threadId, turnId, afterOrdinal },
          'message.parts.result',
        )
      ).parts;
    },

    readAttachment(threadId: string, refId: string): Promise<PayloadOf<'attachment.result'>> {
      return request('attachment.read', { threadId, refId }, 'attachment.result');
    },

    issueGrant(
      refId: string,
      scope: 'read' | 'review' = 'read',
    ): Promise<PayloadOf<'attachment.result'>> {
      return request('grant.issue', { refId, scope }, 'attachment.result');
    },

    revokeGrant(refId: string): Promise<PayloadOf<'attachment.result'>> {
      return request('grant.revoke', { refId }, 'attachment.result');
    },

    async getChecklist(
      threadId: string,
      turnId: string,
    ): Promise<PayloadOf<'checklist.result'>['items']> {
      return (await request('checklist.get', { threadId, turnId }, 'checklist.result')).items;
    },

    async toggleChecklist(input) {
      const reply = await sendAndDecode('checklist.toggle', { ...input });
      if (reply.type === 'thread.accepted') {
        return { kind: 'accepted', payload: reply.payload };
      }
      if (reply.type === 'checklist.stale') {
        return { kind: 'stale', payload: reply.payload };
      }
      throw new AppearanceIpcError('malformed');
    },

    splitTurn(
      threadId: string,
      turnId: string,
      caretByte: number,
    ): Promise<PayloadOf<'turn.split.result'>> {
      return request('turn.split', { threadId, turnId, caretByte }, 'turn.split.result');
    },

    putBlob(input: PayloadOf<'blob.put'>): Promise<PayloadOf<'blob.put.result'>> {
      return request('blob.put', input, 'blob.put.result');
    },

    getBlob(
      digest: string,
    ): Promise<Extract<PayloadOf<'blob.get.result'>, { contentBase64: string }>> {
      return request('blob.get', { digest }, 'blob.get.result') as Promise<
        Extract<PayloadOf<'blob.get.result'>, { contentBase64: string }>
      >;
    },

    getTextBlob(
      digest: string,
    ): Promise<Extract<PayloadOf<'blob.get.result'>, { contentText: string }>> {
      return request('blob.get', { digest, kind: 'text' }, 'blob.get.result') as Promise<
        Extract<PayloadOf<'blob.get.result'>, { contentText: string }>
      >;
    },

    async listHarnesses(): Promise<PayloadOf<'harness.list.result'>['harnesses']> {
      return (await request('harness.list', {}, 'harness.list.result')).harnesses;
    },

    async upsertCustomHarness(
      input: PayloadOf<'harness.custom.upsert'>,
    ): Promise<PayloadOf<'harness.list.result'>['harnesses']> {
      return (await request('harness.custom.upsert', input, 'harness.list.result')).harnesses;
    },

    setThreadWorktree(
      threadId: string,
      rootPath: string,
    ): Promise<PayloadOf<'thread.worktree.result'>> {
      return request('thread.worktree.set', { threadId, rootPath }, 'thread.worktree.result');
    },

    switchHarness(input: PayloadOf<'harness.switch'>): Promise<PayloadOf<'harness.switched'>> {
      return request('harness.switch', input, 'harness.switched');
    },

    async listApprovals(threadId: string): Promise<PayloadOf<'approval.list.result'>['pending']> {
      return (await request('approval.list', { threadId }, 'approval.list.result')).pending;
    },

    respondApproval(input: PayloadOf<'approval.respond'>): Promise<PayloadOf<'approval.resolved'>> {
      return request('approval.respond', input, 'approval.resolved');
    },

    submitUiInteraction(
      input: PayloadOf<'ui_interaction_submit'>,
    ): Promise<PayloadOf<'ui_action_result'>> {
      return request('ui_interaction_submit', input, 'ui_action_result');
    },

    subscribeGenUi(
      listener: (payload: PayloadOf<'ui_spec_patch'>, frameId?: string) => void,
    ): () => void {
      if (!listen) return () => {};
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void listen(GENUI_FRAME_EVENT, (raw) => {
        if (disposed || typeof raw !== 'string') return;
        try {
          const msg = decodeMessage(raw);
          if (msg.type === 'ui_spec_patch') {
            listener(msg.payload, msg.id);
          }
        } catch {
          // Ignore malformed push frames.
        }
      }).then(
        (fn) => {
          if (disposed) {
            fn();
          } else {
            unlisten = fn;
          }
        },
        () => undefined,
      );
      return () => {
        disposed = true;
        unlisten?.();
      };
    },

    rewindTurn(input: PayloadOf<'turn.rewind'>): Promise<PayloadOf<'turn.rewind.result'>> {
      return request('turn.rewind', input, 'turn.rewind.result');
    },

    rewindSymbol(
      input: PayloadOf<'turn.rewind.symbol'>,
    ): Promise<PayloadOf<'turn.rewind.symbol.result'>> {
      return request('turn.rewind.symbol', input, 'turn.rewind.symbol.result');
    },

    listCheckpoints(threadId: string): Promise<PayloadOf<'checkpoint.list.result'>> {
      return request('checkpoint.list', { threadId }, 'checkpoint.list.result');
    },

    listQueue(threadId: string): Promise<PayloadOf<'queue.items'>> {
      return request('queue.list', { threadId }, 'queue.items');
    },

    cancelQueued(threadId: string, itemId: string): Promise<PayloadOf<'queue.items'>> {
      return request('queue.cancel', { threadId, itemId }, 'queue.items');
    },

    promoteQueued(threadId: string, itemId: string): Promise<PayloadOf<'queue.items'>> {
      return request('queue.promote', { threadId, itemId }, 'queue.items');
    },

    async getEngineStatus(): Promise<EngineLinkStatus> {
      const raw = await invoke('engine_link_status');
      return raw === 'reconnecting' ? 'reconnecting' : 'online';
    },

    subscribeEngineStatus(listener: (status: EngineLinkStatus) => void): () => void {
      if (!listen) return () => {};
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void listen(ENGINE_STATUS_EVENT, (raw) => {
        if (disposed) return;
        if (raw === 'reconnecting' || raw === 'online') listener(raw);
      }).then(
        (fn) => {
          if (disposed) fn();
          else unlisten = fn;
        },
        () => undefined,
      );
      return () => {
        disposed = true;
        unlisten?.();
      };
    },

    subscribeQueue(listener: (payload: PayloadOf<'queue.updated'>) => void): () => void {
      if (!listen) return () => {};
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void listen(GENUI_FRAME_EVENT, (raw) => {
        if (disposed || typeof raw !== 'string') return;
        try {
          const msg = decodeMessage(raw);
          if (msg.type === 'queue.updated') {
            listener(msg.payload);
          }
        } catch {
          // Ignore malformed push frames.
        }
      }).then(
        (fn) => {
          if (disposed) {
            fn();
          } else {
            unlisten = fn;
          }
        },
        () => undefined,
      );
      return () => {
        disposed = true;
        unlisten?.();
      };
    },

    importProject(rootPath: string, name?: string): Promise<PayloadOf<'project.list.result'>> {
      return request(
        'project.import',
        name ? { rootPath, name } : { rootPath },
        'project.list.result',
      );
    },

    createProject(input: PayloadOf<'project.create'>): Promise<PayloadOf<'project.list.result'>> {
      return request('project.create', input, 'project.list.result');
    },

    createProjectWorktree(projectId: string): Promise<PayloadOf<'project.worktree.created'>> {
      return request('project.worktree.create', { projectId }, 'project.worktree.created');
    },

    listProjects(): Promise<PayloadOf<'project.list.result'>> {
      return request('project.list', {}, 'project.list.result');
    },

    listExplorer(rootPath: string, relPath?: string): Promise<PayloadOf<'explorer.list.result'>> {
      return request(
        'explorer.list',
        relPath !== undefined ? { rootPath, relPath } : { rootPath },
        'explorer.list.result',
      );
    },

    readExplorerFile(
      rootPath: string,
      relPath: string,
    ): Promise<PayloadOf<'explorer.read.result'>> {
      return request('explorer.read', { rootPath, relPath }, 'explorer.read.result');
    },

    getGitStatus(repoPath: string, distro?: string): Promise<PayloadOf<'git.status.result'>> {
      return request(
        'git.status',
        distro ? { repoPath, distro } : { repoPath },
        'git.status.result',
      );
    },

    getGitDiff(input: PayloadOf<'git.diff'>): Promise<PayloadOf<'git.diff.result'>> {
      return request('git.diff', input, 'git.diff.result');
    },

    applyGitHunk(input: PayloadOf<'git.hunk.apply'>): Promise<PayloadOf<'git.mutation.result'>> {
      return request('git.hunk.apply', input, 'git.mutation.result');
    },

    commitGit(input: PayloadOf<'git.commit'>): Promise<PayloadOf<'git.mutation.result'>> {
      return request('git.commit', input, 'git.mutation.result');
    },

    getGitLog(input: PayloadOf<'git.log'>): Promise<PayloadOf<'git.log.result'>> {
      return request('git.log', input, 'git.log.result');
    },

    getGitBlame(input: PayloadOf<'git.blame'>): Promise<PayloadOf<'git.blame.result'>> {
      return request('git.blame', input, 'git.blame.result');
    },

    getGitBranches(input: PayloadOf<'git.branches'>): Promise<PayloadOf<'git.branches.result'>> {
      return request('git.branches', input, 'git.branches.result');
    },

    gitBranchAction(
      input: PayloadOf<'git.branch.action'>,
    ): Promise<PayloadOf<'git.mutation.result'>> {
      return request('git.branch.action', input, 'git.mutation.result');
    },

    gitSync(input: PayloadOf<'git.sync'>): Promise<PayloadOf<'git.mutation.result'>> {
      return request('git.sync', input, 'git.mutation.result');
    },

    openTerminal(input: PayloadOf<'terminal.open'>): Promise<PayloadOf<'terminal.opened'>> {
      return request('terminal.open', input, 'terminal.opened');
    },

    writeTerminal(terminalId: string, data: string): Promise<PayloadOf<'terminal.ack'>> {
      return request('terminal.write', { terminalId, data }, 'terminal.ack');
    },

    resizeTerminal(
      terminalId: string,
      cols: number,
      rows: number,
    ): Promise<PayloadOf<'terminal.ack'>> {
      return request('terminal.resize', { terminalId, cols, rows }, 'terminal.ack');
    },

    readTerminal(terminalId: string, afterByte: number): Promise<PayloadOf<'terminal.output'>> {
      return request('terminal.read', { terminalId, afterByte }, 'terminal.output');
    },

    closeTerminal(terminalId: string): Promise<PayloadOf<'terminal.ack'>> {
      return request('terminal.close', { terminalId }, 'terminal.ack');
    },

    listTerminalProfiles(): Promise<PayloadOf<'terminal.profiles.result'>> {
      return request('terminal.profiles', {}, 'terminal.profiles.result');
    },

    listExternalApps(): Promise<PayloadOf<'workspace.apps.list.result'>> {
      return request('workspace.apps.list', {}, 'workspace.apps.list.result');
    },

    openExternal(
      input: PayloadOf<'workspace.openExternal'>,
    ): Promise<PayloadOf<'workspace.openExternal.result'>> {
      return request('workspace.openExternal', input, 'workspace.openExternal.result');
    },

    getProviderRoster(): Promise<PayloadOf<'provider.roster'>> {
      return request('provider.roster.get', {}, 'provider.roster');
    },

    upsertProvider(
      input: PayloadOf<'provider.upsert'>,
    ): Promise<PayloadOf<'provider.upsert.result'>> {
      return request('provider.upsert', input, 'provider.upsert.result');
    },

    async setProviderEnabled(providerId: string, enabled: boolean) {
      const reply = await request(
        'provider.enable',
        { providerId, enabled },
        'provider.enable.result',
      );
      return reply.provider;
    },

    async setProviderBindings(providerId: string, useWiths: readonly string[]) {
      const reply = await request(
        'provider.bindings.set',
        { providerId, useWiths: [...useWiths] },
        'provider.bindings.set.result',
      );
      return reply.provider;
    },

    deleteProvider(providerId: string): Promise<PayloadOf<'provider.delete.result'>> {
      return request('provider.delete', { providerId }, 'provider.delete.result');
    },

    fetchProviderModels(providerId: string): Promise<PayloadOf<'provider.models.fetch.result'>> {
      return request('provider.models.fetch', { providerId }, 'provider.models.fetch.result');
    },

    probeProviderModels(
      input: PayloadOf<'provider.models.probe'>,
    ): Promise<PayloadOf<'provider.models.probe.result'>> {
      return request('provider.models.probe', input, 'provider.models.probe.result');
    },

    addProviderModel(
      input: PayloadOf<'provider.model.add'>,
    ): Promise<PayloadOf<'provider.model.add.result'>> {
      return request('provider.model.add', input, 'provider.model.add.result');
    },

    removeProviderModel(
      input: PayloadOf<'provider.model.remove'>,
    ): Promise<PayloadOf<'provider.model.remove.result'>> {
      return request('provider.model.remove', input, 'provider.model.remove.result');
    },

    updateProviderModel(
      input: PayloadOf<'provider.model.update'>,
    ): Promise<PayloadOf<'provider.model.update.result'>> {
      return request('provider.model.update', input, 'provider.model.update.result');
    },

    probeHarnesses(): Promise<PayloadOf<'harness.probe.result'>> {
      return request('harness.probe', {}, 'harness.probe.result');
    },

    testProvider(providerId: string, modelId?: string): Promise<PayloadOf<'provider.test.result'>> {
      return request(
        'provider.test',
        modelId === undefined ? { providerId } : { providerId, modelId },
        'provider.test.result',
      );
    },

    async setProviderKey(providerId: string, key: string): Promise<boolean> {
      return Boolean(await invoke('provider_key_store', { providerId, key }));
    },

    async removeProviderKey(providerId: string): Promise<boolean> {
      return Boolean(await invoke('provider_key_remove', { providerId }));
    },

    async hasProviderKey(providerId: string): Promise<boolean> {
      return Boolean(await invoke('provider_key_has', { providerId }));
    },

    listParallel(): Promise<PayloadOf<'parallel.list.result'>> {
      return request('parallel.list', {}, 'parallel.list.result');
    },

    fanoutParallel(
      input: PayloadOf<'parallel.fanout'>,
    ): Promise<PayloadOf<'parallel.fanout.result'>> {
      return request('parallel.fanout', input, 'parallel.fanout.result');
    },

    recordParallelCandidate(
      input: PayloadOf<'parallel.candidate.record'>,
    ): Promise<PayloadOf<'parallel.candidate.result'>> {
      return request('parallel.candidate.record', input, 'parallel.candidate.result');
    },

    generateWalkthrough(
      input: PayloadOf<'walkthrough.generate'>,
    ): Promise<PayloadOf<'walkthrough.result'>> {
      return request('walkthrough.generate', input, 'walkthrough.result');
    },

    startFusion(input: PayloadOf<'fusion.start'>): Promise<PayloadOf<'fusion.result'>> {
      return request('fusion.start', input, 'fusion.result');
    },

    resolveFusion(input: PayloadOf<'fusion.resolve'>): Promise<PayloadOf<'fusion.result'>> {
      return request('fusion.resolve', input, 'fusion.result');
    },

    upsertForgeGrant(
      input: PayloadOf<'forge.grant.upsert'>,
    ): Promise<PayloadOf<'forge.grant.result'>> {
      return request('forge.grant.upsert', input, 'forge.grant.result');
    },

    runForgeAction(
      input: PayloadOf<'forge.action.run'>,
    ): Promise<PayloadOf<'forge.action.result'>> {
      return request('forge.action.run', input, 'forge.action.result');
    },

    listExtensibility(): Promise<PayloadOf<'extensibility.list.result'>> {
      return request('extensibility.list', {}, 'extensibility.list.result');
    },

    upsertComputerUseGrant(
      input: PayloadOf<'computer_use.grant.upsert'>,
    ): Promise<PayloadOf<'computer_use.grant.result'>> {
      return request('computer_use.grant.upsert', input, 'computer_use.grant.result');
    },

    previewComputerUseAction(
      input: PayloadOf<'computer_use.action.preview'>,
    ): Promise<PayloadOf<'computer_use.action.result'>> {
      return request('computer_use.action.preview', input, 'computer_use.action.result');
    },

    abortComputerUse(reason: string): Promise<PayloadOf<'computer_use.action.result'>> {
      return request('computer_use.abort', { reason }, 'computer_use.action.result');
    },

    createVaultRequest(
      input: PayloadOf<'vault.request.create'>,
    ): Promise<PayloadOf<'vault.request.result'>> {
      return request('vault.request.create', input, 'vault.request.result');
    },

    revokeVaultRequest(handleId: string): Promise<PayloadOf<'vault.request.result'>> {
      return request('vault.request.revoke', { handleId }, 'vault.request.result');
    },

    upsertMcpServer(
      input: PayloadOf<'mcp.server.upsert'>,
    ): Promise<PayloadOf<'mcp.server.result'>> {
      return request('mcp.server.upsert', input, 'mcp.server.result');
    },

    invokeMcpTool(input: PayloadOf<'mcp.tool.invoke'>): Promise<PayloadOf<'mcp.tool.result'>> {
      return request('mcp.tool.invoke', input, 'mcp.tool.result');
    },

    registerPlugin(input: PayloadOf<'plugin.register'>): Promise<PayloadOf<'plugin.result'>> {
      return request('plugin.register', input, 'plugin.result');
    },

    runPluginBlockAction(
      input: PayloadOf<'plugin.block.action'>,
    ): Promise<PayloadOf<'plugin.result'>> {
      return request('plugin.block.action', input, 'plugin.result');
    },

    listAutomation(): Promise<PayloadOf<'automation.list.result'>> {
      return request('automation.list', {}, 'automation.list.result');
    },

    pairClient(input: PayloadOf<'paired.client.pair'>): Promise<PayloadOf<'paired.client.result'>> {
      return request('paired.client.pair', input, 'paired.client.result');
    },

    revokeClient(clientId: string): Promise<PayloadOf<'paired.client.result'>> {
      return request('paired.client.revoke', { clientId }, 'paired.client.result');
    },

    sendPairedCommand(
      input: PayloadOf<'paired.client.command'>,
    ): Promise<PayloadOf<'paired.client.command.result'>> {
      return request('paired.client.command', input, 'paired.client.command.result');
    },

    createWorkerLease(
      input: PayloadOf<'remote.worker.lease.create'>,
    ): Promise<PayloadOf<'remote.worker.result'>> {
      return request('remote.worker.lease.create', input, 'remote.worker.result');
    },

    reconcileWorkerLease(
      input: PayloadOf<'remote.worker.reconcile'>,
    ): Promise<PayloadOf<'remote.worker.result'>> {
      return request('remote.worker.reconcile', input, 'remote.worker.result');
    },

    upsertWorkflow(input: PayloadOf<'workflow.upsert'>): Promise<PayloadOf<'workflow.result'>> {
      return request('workflow.upsert', input, 'workflow.result');
    },

    startWorkflowRun(
      input: PayloadOf<'workflow.run.start'>,
    ): Promise<PayloadOf<'workflow.result'>> {
      return request('workflow.run.start', input, 'workflow.result');
    },

    upsertSchedule(input: PayloadOf<'schedule.upsert'>): Promise<PayloadOf<'schedule.result'>> {
      return request('schedule.upsert', input, 'schedule.result');
    },

    evaluateSchedules(
      input: PayloadOf<'schedule.evaluate'>,
    ): Promise<PayloadOf<'schedule.result'>> {
      return request('schedule.evaluate', input, 'schedule.result');
    },

    upsertBridgeBinding(
      input: PayloadOf<'bridge.binding.upsert'>,
    ): Promise<PayloadOf<'bridge.result'>> {
      return request('bridge.binding.upsert', input, 'bridge.result');
    },

    dispatchBridgeCommand(
      input: PayloadOf<'bridge.command.dispatch'>,
    ): Promise<PayloadOf<'bridge.result'>> {
      return request('bridge.command.dispatch', input, 'bridge.result');
    },

    getQualificationStatus(): Promise<PayloadOf<'qualification.status.result'>> {
      return request('qualification.status', {}, 'qualification.status.result');
    },

    listSkills(input: PayloadOf<'skills.list'> = {}): Promise<PayloadOf<'skills.list.result'>> {
      return request('skills.list', input, 'skills.list.result');
    },

    importExternalProjects(): Promise<PayloadOf<'projects.importExternal.result'>> {
      return request('projects.importExternal', {}, 'projects.importExternal.result');
    },

    createBackup(input: PayloadOf<'backup.create'>): Promise<PayloadOf<'backup.create.result'>> {
      return request('backup.create', input, 'backup.create.result');
    },

    restoreBackup(input: PayloadOf<'backup.restore'>): Promise<PayloadOf<'backup.restore.result'>> {
      return request('backup.restore', input, 'backup.restore.result');
    },

    stageUpdate(input: PayloadOf<'update.stage'>): Promise<PayloadOf<'update.result'>> {
      return request('update.stage', input, 'update.result');
    },

    runBenchmark(input: PayloadOf<'benchmark.run'>): Promise<PayloadOf<'benchmark.result'>> {
      return request('benchmark.run', input, 'benchmark.result');
    },

    getContextSettings(): Promise<PayloadOf<'context.settings'>> {
      return request('context.settings.get', {}, 'context.settings');
    },

    updateContextSettings(
      settings: PayloadOf<'context.settings.update'>['settings'],
    ): Promise<PayloadOf<'context.settings'>> {
      return request('context.settings.update', { settings }, 'context.settings');
    },

    getContextStats(): Promise<PayloadOf<'context.stats'>> {
      return request('context.stats.get', {}, 'context.stats');
    },

    clearContextCache(namespace?: string): Promise<PayloadOf<'context.stats'>> {
      return request('context.cache.clear', namespace ? { namespace } : {}, 'context.stats');
    },

    preflightSwitch(
      input: PayloadOf<'context.switch.preflight'>,
    ): Promise<PayloadOf<'context.switch.preflight.result'>> {
      return request('context.switch.preflight', input, 'context.switch.preflight.result');
    },

    runCompaction(threadId: string): Promise<PayloadOf<'context.compact.result'>> {
      return request('context.compact.run', { threadId }, 'context.compact.result');
    },

    async probeOptionalTool(toolId: string): Promise<PayloadOf<'tools.optional.state'>['tool']> {
      return (await request('tools.optional.probe', { toolId }, 'tools.optional.state')).tool;
    },

    async installOptionalTool(toolId: string): Promise<PayloadOf<'tools.optional.state'>['tool']> {
      return (await request('tools.optional.install', { toolId }, 'tools.optional.state')).tool;
    },

    async getGatedBrowserToolSchemas(
      input: PayloadOf<'tools.optional.schemas.get'>,
    ): Promise<PayloadOf<'tools.optional.schemas'>['schemas']> {
      return (await request('tools.optional.schemas.get', input, 'tools.optional.schemas')).schemas;
    },

    listSubagents(threadId: string, turnId?: string): Promise<PayloadOf<'subagent.list.result'>> {
      return request(
        'subagent.list',
        { threadId, ...(turnId ? { turnId } : {}) },
        'subagent.list.result',
      );
    },

    abortSubagent(threadId: string, runId: string): Promise<PayloadOf<'subagent.abort.result'>> {
      return request('subagent.abort', { threadId, runId }, 'subagent.abort.result');
    },

    getSubagentSettings(): Promise<PayloadOf<'subagents.settings.result'>> {
      return request('subagents.settings.get', {}, 'subagents.settings.result');
    },

    setSubagentSettings(
      settings: PayloadOf<'subagents.settings.set'>['settings'],
    ): Promise<PayloadOf<'subagents.settings.result'>> {
      return request('subagents.settings.set', { settings }, 'subagents.settings.result');
    },

    dispatchSubagent(
      threadId: string,
      profileId: string,
      task: string,
    ): Promise<PayloadOf<'subagent.dispatch.result'>> {
      return request(
        'subagent.dispatch',
        { threadId, profileId, task },
        'subagent.dispatch.result',
      );
    },

    scanRepoAgents(input: {
      readonly threadId?: string;
      readonly includeForeign?: boolean;
    }): Promise<PayloadOf<'subagents.repoAgents.scan.result'>> {
      return request(
        'subagents.repoAgents.scan',
        {
          ...(input.threadId ? { threadId: input.threadId } : {}),
          ...(input.includeForeign !== undefined ? { includeForeign: input.includeForeign } : {}),
        },
        'subagents.repoAgents.scan.result',
      );
    },

    importRepoAgents(
      profiles: PayloadOf<'subagents.repoAgents.import'>['profiles'],
    ): Promise<PayloadOf<'subagents.settings.result'>> {
      return request('subagents.repoAgents.import', { profiles }, 'subagents.settings.result');
    },

    getUsageRailSettings(): Promise<PayloadOf<'usage.settings.result'>> {
      return request('usage.settings.get', {}, 'usage.settings.result');
    },

    setUsageRailSettings(
      settings: PayloadOf<'usage.settings.set'>['settings'],
    ): Promise<PayloadOf<'usage.settings.result'>> {
      return request('usage.settings.set', { settings }, 'usage.settings.result');
    },

    getProjectSettings(rootPath: string): Promise<PayloadOf<'project.settings.result'>> {
      return request('project.settings.get', { rootPath }, 'project.settings.result');
    },

    setProjectSettings(
      rootPath: string,
      autoVerify: PayloadOf<'project.settings.set'>['autoVerify'],
    ): Promise<PayloadOf<'project.settings.result'>> {
      return request('project.settings.set', { rootPath, autoVerify }, 'project.settings.result');
    },

    subscribeSubagent(listener: (payload: PayloadOf<'subagent.update'>) => void): () => void {
      if (!listen) return () => {};
      let disposed = false;
      let unlisten: (() => void) | undefined;
      // The supervisor holds two engine sockets and both forward unsolicited pushes, so every
      // `subagent.update` arrives twice with the same envelope id: deliver each id once.
      const seen = createRecentIdSet(SUBAGENT_UPDATE_DEDUPE_WINDOW);
      void listen(GENUI_FRAME_EVENT, (raw) => {
        if (disposed || typeof raw !== 'string') return;
        try {
          const msg = decodeMessage(raw);
          if (msg.type === 'subagent.update') {
            if (!seen.add(msg.id)) return;
            listener(msg.payload);
          }
        } catch {
          // Ignore malformed push frames.
        }
      }).then(
        (fn) => {
          if (disposed) {
            fn();
          } else {
            unlisten = fn;
          }
        },
        () => undefined,
      );
      return () => {
        disposed = true;
        unlisten?.();
      };
    },

    onEngineReconnected(listener: () => void): () => void {
      if (!listen) return () => {};
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void listen(ENGINE_RECONNECTED_EVENT, () => {
        if (!disposed) listener();
      }).then(
        (fn) => {
          if (disposed) {
            fn();
          } else {
            unlisten = fn;
          }
        },
        () => undefined,
      );
      return () => {
        disposed = true;
        unlisten?.();
      };
    },

    async attach(): Promise<AttachedInfo> {
      return (await invoke('engine_attach')) as AttachedInfo;
    },

    async detach(): Promise<void> {
      await invoke('engine_detach');
    },

    async getStatus(id = 'ui-status'): Promise<Message> {
      const rawJson = encodeMessage({
        v: PROTOCOL_VERSION,
        id,
        type: 'engine.status.get',
        payload: {},
      });
      const reply = (await invoke('engine_send', { rawJson })) as string;
      return decodeMessage(reply);
    },

    async runFakeStream(
      streamId: string,
      seed: number,
      tokensPerSecond: number,
      maxTokens: number,
    ): Promise<Message[]> {
      const rawJson = encodeMessage({
        v: PROTOCOL_VERSION,
        id: `ui-start-${streamId}`,
        type: 'stream.start',
        payload: { streamId, seed, tokensPerSecond, maxTokens },
      });
      const replies = (await invoke('engine_stream', { rawJson })) as string[];
      return replies.map((line) => decodeMessage(line));
    },

    async quit(drainTimeoutMs = 2000): Promise<void> {
      await invoke('engine_quit', { drainTimeoutMs });
    },
  };
}
