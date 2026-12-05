import { DEFAULT_CONTEXT_SETTINGS } from '@usagii/shared';
import type { AppearanceSessionIpc } from './appearance-session';
import type {
  AutomationSessionIpc,
  ChatSessionIpc,
  ContextSessionIpc,
  ExtensibilitySessionIpc,
  OptionalToolsSessionIpc,
  ParallelSessionIpc,
  ProviderSessionIpc,
  QualificationSessionIpc,
  WorkspaceSessionIpc,
} from './engine-ipc';
import { PreviewIpcError, type PreviewIpcPort } from './preview-ipc';

/** Union accepted by `AppShellProps['ipc']`. */
export type ShellIpcInput =
  | AppearanceSessionIpc
  | (AppearanceSessionIpc & ChatSessionIpc)
  | (AppearanceSessionIpc & ChatSessionIpc & WorkspaceSessionIpc)
  | (AppearanceSessionIpc & ChatSessionIpc & WorkspaceSessionIpc & ProviderSessionIpc)
  | (AppearanceSessionIpc &
      ChatSessionIpc &
      WorkspaceSessionIpc &
      ProviderSessionIpc &
      ParallelSessionIpc)
  | (AppearanceSessionIpc &
      ChatSessionIpc &
      WorkspaceSessionIpc &
      ProviderSessionIpc &
      ParallelSessionIpc &
      ExtensibilitySessionIpc)
  | (AppearanceSessionIpc &
      ChatSessionIpc &
      WorkspaceSessionIpc &
      ProviderSessionIpc &
      ParallelSessionIpc &
      ExtensibilitySessionIpc &
      AutomationSessionIpc)
  | (AppearanceSessionIpc &
      ChatSessionIpc &
      WorkspaceSessionIpc &
      ProviderSessionIpc &
      ParallelSessionIpc &
      ExtensibilitySessionIpc &
      AutomationSessionIpc &
      QualificationSessionIpc)
  | (AppearanceSessionIpc &
      ChatSessionIpc &
      WorkspaceSessionIpc &
      ProviderSessionIpc &
      ParallelSessionIpc &
      ExtensibilitySessionIpc &
      AutomationSessionIpc &
      QualificationSessionIpc &
      ContextSessionIpc)
  | (AppearanceSessionIpc &
      ChatSessionIpc &
      WorkspaceSessionIpc &
      ProviderSessionIpc &
      ParallelSessionIpc &
      ExtensibilitySessionIpc &
      AutomationSessionIpc &
      QualificationSessionIpc &
      ContextSessionIpc &
      OptionalToolsSessionIpc);

/** Subset of shell props needed to resolve optional IPC ports to real or noop implementations. */
export interface ResolvableShellIpcProps {
  readonly ipc: ShellIpcInput;
  readonly chatIpc?: ChatSessionIpc;
  readonly workspaceIpc?: WorkspaceSessionIpc;
  readonly providerIpc?: ProviderSessionIpc;
  readonly parallelIpc?: ParallelSessionIpc;
  readonly extensibilityIpc?: ExtensibilitySessionIpc;
  readonly automationIpc?: AutomationSessionIpc;
  readonly qualificationIpc?: QualificationSessionIpc;
  readonly contextIpc?: ContextSessionIpc;
  readonly optionalToolsIpc?: OptionalToolsSessionIpc;
  readonly previewIpc?: PreviewIpcPort;
}

export function createNoopChatIpc(): ChatSessionIpc {
  const emptyThread = '00000000-0000-4000-8000-000000000000';
  return {
    async createThread(_title) {
      return { threadId: emptyThread, turnId: null, firstSeq: '1', lastSeq: '1' };
    },
    async listThreads() {
      return { items: [], nextCursor: null };
    },
    async openThread(threadId) {
      return { threadId, title: '', archived: false, pinned: false, rows: [], nextAfterSeq: null };
    },
    async sendTurn(input) {
      return { threadId: input.threadId, turnId: emptyThread, firstSeq: '1', lastSeq: '1' };
    },
    async stopTurn(threadId, turnId) {
      return { threadId, turnId, firstSeq: '1', lastSeq: '1' };
    },
    async retryTurn(threadId, turnId) {
      return { threadId, turnId, firstSeq: '1', lastSeq: '1' };
    },
    async getTurnDisplay(threadId, turnId) {
      return {
        threadId,
        turnId,
        batch: 0,
        committedSeq: null,
        delivery: { kind: 'unchanged' },
      };
    },
    async archiveThread(threadId) {
      return { threadId, turnId: null, firstSeq: '1', lastSeq: '1' };
    },
    async pinThread(threadId) {
      return { threadId, turnId: null, firstSeq: '1', lastSeq: '1' };
    },
    async setThreadFilter(filter) {
      return filter;
    },
    async getThreadFilter() {
      return 'active';
    },
    async searchThreads() {
      return [];
    },
    async getMessageParts() {
      return [];
    },
    async readAttachment(threadId, refId) {
      return { threadId, refId, granted: false };
    },
    async issueGrant(refId) {
      return { threadId: emptyThread, refId, granted: false };
    },
    async revokeGrant(refId) {
      return { threadId: emptyThread, refId, granted: false };
    },
    async getChecklist() {
      return [];
    },
    async toggleChecklist(input) {
      return {
        kind: 'accepted',
        payload: { threadId: input.threadId, turnId: input.turnId, firstSeq: '1', lastSeq: '1' },
      };
    },
    async splitTurn(threadId, sourceTurnId, caretByte) {
      return {
        threadId,
        sourceThreadId: threadId,
        sourceTurnId,
        caretByte,
        firstSeq: '1',
        lastSeq: '1',
      };
    },
    async putBlob(input) {
      return {
        digest: '0'.repeat(64),
        mediaType: input.mediaType,
        width: input.width,
        height: input.height,
        byteLength: 1,
      };
    },
    async getBlob(digest) {
      return {
        digest,
        mediaType: 'image/png',
        width: 1,
        height: 1,
        contentBase64: 'AQIDBA==',
      };
    },
    async getTextBlob(digest) {
      return {
        digest,
        mediaType: 'text/plain' as const,
        byteLength: 1,
        contentText: ' ',
      };
    },
    async listHarnesses() {
      return [];
    },
    async upsertCustomHarness() {
      return [];
    },
    async setThreadWorktree(threadId, rootPath) {
      return { threadId, rootPath, envKind: 'windows', distro: null };
    },
    async switchHarness(input) {
      return {
        threadId: input.threadId,
        packetId: 'pkt-noop',
        digest: '0'.repeat(64),
        prefixHash: '0'.repeat(64),
        selectedCount: 0,
        omittedCount: 0,
        targetRoute: input.targetRoute,
        targetHarnessId: input.targetHarnessId ?? null,
      };
    },
    async listApprovals() {
      return [];
    },
    async respondApproval(input) {
      return {
        threadId: input.threadId,
        requestId: input.requestId,
        decision: input.decision,
        applied: false,
      };
    },
    async submitUiInteraction(input) {
      return {
        threadId: input.threadId,
        turnId: input.turnId,
        blockId: input.blockId,
        actionId: input.actionId,
        status: 'ok',
      };
    },
  };
}

export function createNoopWorkspaceIpc(): WorkspaceSessionIpc {
  return {
    async importProject() {
      return { projects: [], activeProjectId: null };
    },
    async listProjects() {
      return { projects: [], activeProjectId: null };
    },
    async listExplorer(rootPath, relPath = '') {
      return { rootPath, relPath, entries: [] };
    },
    async readExplorerFile(rootPath, relPath) {
      return { rootPath, relPath, isBinary: false, truncated: false, content: '' };
    },
    async getGitStatus(repoPath) {
      return {
        repoPath,
        envKind: 'windows',
        branch: null,
        headOid: null,
        indexVersion: '0'.repeat(64),
        entries: [],
        worktrees: [],
      };
    },
    async getGitDiff(input) {
      return {
        repoPath: input.repoPath,
        staged: input.staged,
        indexVersion: '0'.repeat(64),
        files: [],
      };
    },
    async applyGitHunk(input) {
      return {
        applied: false,
        stale: false,
        indexVersion: input.expectedIndexVersion,
        oid: null,
      };
    },
    async commitGit(input) {
      return {
        applied: false,
        stale: false,
        indexVersion: input.expectedIndexVersion,
        oid: null,
      };
    },
    async getGitLog(input) {
      return { repoPath: input.repoPath, commits: [] };
    },
    async getGitBlame(input) {
      return { repoPath: input.repoPath, filePath: input.filePath, lines: [] };
    },
    async openTerminal(input) {
      return { terminalId: 'pty-noop', envKind: 'windows', cols: input.cols, rows: input.rows };
    },
    async writeTerminal(terminalId) {
      return { terminalId, ok: false };
    },
    async resizeTerminal(terminalId) {
      return { terminalId, ok: false };
    },
    async readTerminal(terminalId) {
      return { terminalId, startByte: 0, nextByte: 0, data: '', exited: true, exitCode: 0 };
    },
    async closeTerminal(terminalId) {
      return { terminalId, ok: false };
    },
  };
}

export function resolveChatIpc(props: ResolvableShellIpcProps): ChatSessionIpc {
  if (props.chatIpc) {
    return props.chatIpc;
  }
  if ('listThreads' in props.ipc) {
    return props.ipc;
  }
  return createNoopChatIpc();
}

export function resolveWorkspaceIpc(props: ResolvableShellIpcProps): WorkspaceSessionIpc {
  if (props.workspaceIpc) {
    return props.workspaceIpc;
  }
  if ('listProjects' in props.ipc) {
    return props.ipc;
  }
  return createNoopWorkspaceIpc();
}

export function createNoopPreviewIpc(): PreviewIpcPort {
  let url = 'http://127.0.0.1:4173/';
  let generation = 1;
  const snapshot = () => ({
    targetId: 'preview',
    kind: 'isolated_webview2' as const,
    url,
    isolationVerdict: 'proven' as const,
    certificationKind: 'isolated_webview2_brokered' as const,
    isWebView2Certification: false,
    isRealDeviceCertification: false,
    attachedBy: null,
    navigationGeneration: generation,
  });
  return {
    async getStatus() {
      return snapshot();
    },
    async openPreview(nextUrl) {
      url = nextUrl;
      generation += 1;
      return snapshot();
    },
    async navigate(nextUrl) {
      url = nextUrl;
      generation += 1;
      return snapshot();
    },
    async setVisibility() {},
    async focusPreview() {},
  };
}

export function resolvePreviewIpc(props: ResolvableShellIpcProps): PreviewIpcPort {
  return props.previewIpc ?? createNoopPreviewIpc();
}

// Ports without M11 tab commands (noop shell, older fakes) get an empty, inert tab list.
export function resolvePreviewTabPort(ipc: PreviewIpcPort) {
  const unsupported = async (): Promise<never> => {
    throw new PreviewIpcError('operation_failed');
  };
  return {
    ...ipc,
    listTabs: () => ipc.listTabs?.() ?? Promise.resolve({ tabs: [], activeTabId: null }),
    openTab: (url: string) => ipc.openTab?.(url) ?? unsupported(),
    closeTab: (tabId: string) => ipc.closeTab?.(tabId) ?? unsupported(),
    switchTab: (tabId: string) => ipc.switchTab?.(tabId) ?? unsupported(),
    setZoom: (tabId: string, zoom: number) => ipc.setZoom?.(tabId, zoom) ?? unsupported(),
    setTheme: (scheme: 'light' | 'dark' | 'system') => ipc.setTheme?.(scheme) ?? unsupported(),
    subscribeTabEvents: (
      handler: Parameters<NonNullable<PreviewIpcPort['subscribeTabEvents']>>[0],
    ) => ipc.subscribeTabEvents?.(handler) ?? (() => undefined),
  };
}

export function resolveBrowserStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Storage access can throw in sandboxed contexts; browser state then lives in memory.
  }
  const memory = new Map<string, string>();
  return {
    getItem: (name) => memory.get(name) ?? null,
    setItem: (name, value) => void memory.set(name, value),
    removeItem: (name) => void memory.delete(name),
  };
}

export function createNoopProviderIpc(): ProviderSessionIpc {
  return {
    async getProviderRoster() {
      return { providers: [], models: [], harnesses: [] };
    },
    async upsertProvider(input) {
      return {
        provider: {
          providerId: input.providerId ?? 'custom:noop',
          displayName: input.displayName,
          kind: 'custom',
          apiStyle: input.apiStyle,
          useWith: input.useWith,
          compatibility:
            input.compatibility ??
            (input.apiStyle === 'anthropic' ? 'anthropic-compatible' : 'openai-compatible'),
          baseUrl: input.baseUrl,
          modelsEndpoint: input.modelsEndpoint ?? '/v1/models',
          models: input.models,
          accessMode: input.accessMode ?? 'api_key',
          accountAlias: input.accountAlias ?? input.displayName,
          enabled: input.enabled ?? true,
          available: true,
          unavailableReason: null,
          hasKey: false,
          updatedAt: 0,
        },
      };
    },
    async setProviderEnabled(providerId) {
      throw Object.assign(new Error('unknown_provider'), { code: 'unknown_provider', providerId });
    },
    async setProviderBindings(providerId) {
      throw Object.assign(new Error('unknown_provider'), { code: 'unknown_provider', providerId });
    },
    async probeProviderModels() {
      return { ok: false, errorCode: 'unsupported', models: [] };
    },
    async addProviderModel(input) {
      throw Object.assign(new Error('unknown_provider'), {
        code: 'unknown_provider',
        providerId: input.providerId,
      });
    },
    async removeProviderModel(input) {
      throw Object.assign(new Error('unknown_provider'), {
        code: 'unknown_provider',
        providerId: input.providerId,
      });
    },
    async deleteProvider(providerId) {
      return { providerId, removed: false };
    },
    async fetchProviderModels(providerId) {
      return {
        diff: {
          providerId,
          fetchedAt: 0,
          ok: true,
          errorCode: null,
          added: [],
          changed: [],
          retired: [],
          preservedWorkingList: false,
        },
        models: [],
      };
    },
    async updateProviderModel(input) {
      return {
        model: {
          routeId: input.routeId,
          harnessId: 'direct-api',
          providerId: 'openai',
          modelId: 'gpt-4.1-mini',
          displayName: 'GPT-4.1 mini',
          contextWindow: null,
          hidden: input.hidden ?? false,
          favorite: input.favorite ?? false,
          lastUsedAt: input.lastUsedAt ?? null,
          retired: false,
          provenance: 'catalog',
          capabilities: {
            images: 'unknown',
            tools: 'unknown',
            reasoningEffort: 'unknown',
            cacheControl: 'unknown',
          },
        },
      };
    },
    async probeHarnesses() {
      return { harnesses: [] };
    },
    async testProvider(providerId) {
      return {
        providerId,
        ok: false,
        errorCode: 'key_required',
        message: null,
        latencyMs: null,
      };
    },
    async setProviderKey() {
      return false;
    },
    async removeProviderKey() {
      return false;
    },
    async hasProviderKey() {
      return false;
    },
  };
}

export function resolveProviderIpc(props: ResolvableShellIpcProps): ProviderSessionIpc {
  if (props.providerIpc) {
    return props.providerIpc;
  }
  if ('getProviderRoster' in props.ipc) {
    return props.ipc;
  }
  return createNoopProviderIpc();
}

export function createNoopParallelIpc(): ParallelSessionIpc {
  return {
    async listParallel() {
      return { runs: [], walkthroughs: [], fusions: [], grants: [], snapshots: [] };
    },
    async fanoutParallel(input) {
      return {
        run: {
          runId: 'parallel-noop',
          repoPath: input.repoPath,
          baseBranch: input.baseBranch,
          baseOid: input.baseOid,
          promptSummary: input.promptSummary,
          createdAt: 0,
          candidates: [
            {
              candidateId: 'parallel-noop-c1',
              runId: 'parallel-noop',
              label: 'Candidate 1',
              routeId: input.candidateRoutes[0] ?? 'direct-api:openai:gpt-4.1-mini',
              branchName: 'usagii/p-noop-c1',
              worktreePath: `${input.repoPath}/.usagii/worktrees/noop-c1`,
              baseOid: input.baseOid,
              devServerPort: 4201,
              terminalSlotId: 'pty:noop:c1',
              browserTargetId: 'preview:noop:c1',
              status: 'pending',
              patchHash: null,
              indexVersion: null,
              changedFiles: [],
              testPassed: null,
              testSummary: null,
              updatedAt: 0,
            },
          ],
        },
      };
    },
    async recordParallelCandidate(input) {
      return {
        candidate: {
          candidateId: input.candidateId,
          runId: 'parallel-noop',
          label: 'Candidate 1',
          routeId: 'direct-api:openai:gpt-4.1-mini',
          branchName: 'usagii/p-noop-c1',
          worktreePath: '.usagii/worktrees/noop-c1',
          baseOid: '0'.repeat(40),
          devServerPort: 4201,
          terminalSlotId: 'pty:noop:c1',
          browserTargetId: 'preview:noop:c1',
          status: input.status,
          patchHash: input.patchHash,
          indexVersion: input.indexVersion,
          changedFiles: [...input.changedFiles],
          testPassed: input.testPassed,
          testSummary: input.testSummary,
          updatedAt: 0,
        },
      };
    },
    async generateWalkthrough() {
      return { items: [] };
    },
    async startFusion(input) {
      return {
        session: {
          fusionId: 'fusion-noop',
          runId: input.runId,
          fusionBranch: 'usagii/fusion-noop',
          fusionWorktreePath: '.usagii/fusion/noop',
          baseOid: '0'.repeat(40),
          contributingCandidateIds: [...input.candidateIds],
          contributingPatchHashes: {},
          conflicts: [],
          checksPassed: null,
          checksSummary: null,
          status: 'draft',
          createdAt: 0,
          updatedAt: 0,
        },
      };
    },
    async resolveFusion(input) {
      return {
        session: {
          fusionId: input.fusionId,
          runId: 'parallel-noop',
          fusionBranch: 'usagii/fusion-noop',
          fusionWorktreePath: '.usagii/fusion/noop',
          baseOid: '0'.repeat(40),
          contributingCandidateIds: ['parallel-noop-c1'],
          contributingPatchHashes: {},
          conflicts: [],
          checksPassed: true,
          checksSummary: null,
          status: 'verified',
          createdAt: 0,
          updatedAt: 0,
        },
      };
    },
    async upsertForgeGrant(input) {
      return {
        grant: {
          grantId: input.grantId,
          provider: input.provider,
          host: input.host,
          ownerRepo: input.ownerRepo,
          accountAlias: input.accountAlias,
          allowedActions: [...input.allowedActions],
          active: input.active,
          createdAt: 0,
        },
      };
    },
    async runForgeAction() {
      return { allowed: false, blocker: 'scope_denied', snapshot: null };
    },
  };
}

export function resolveParallelIpc(props: ResolvableShellIpcProps): ParallelSessionIpc {
  if (props.parallelIpc) {
    return props.parallelIpc;
  }
  if ('listParallel' in props.ipc && 'fanoutParallel' in props.ipc) {
    return props.ipc;
  }
  return createNoopParallelIpc();
}

export function createNoopExtensibilityIpc(): ExtensibilitySessionIpc {
  return {
    async listExtensibility() {
      return {
        computerUseGrants: [],
        computerUseLeases: [],
        vaultHandles: [],
        mcpServers: [],
        plugins: [],
        blocks: [],
      };
    },
    async upsertComputerUseGrant(input) {
      return { grant: { ...input, updatedAt: 0 } };
    },
    async previewComputerUseAction(input) {
      return {
        allowed: false,
        lease: {
          leaseId: 'lease-noop',
          grantId: 'grant-noop',
          windowId: input.windowId,
          actionKind: input.actionKind,
          previewDigest: input.previewDigest,
          status: 'denied',
          blocker: 'grant_denied',
          expiresAt: 0,
          updatedAt: 0,
        },
      };
    },
    async abortComputerUse(reason) {
      return {
        allowed: false,
        lease: {
          leaseId: 'lease-noop',
          grantId: 'grant-noop',
          windowId: 'none',
          actionKind: 'click',
          previewDigest: '0'.repeat(64),
          status: 'aborted',
          blocker: reason,
          expiresAt: 0,
          updatedAt: 0,
        },
      };
    },
    async createVaultRequest(input) {
      return {
        handle: {
          handleId: input.handleId,
          label: input.label,
          purpose: input.purpose,
          consumerId: input.consumerId,
          consumerKind: input.consumerKind,
          envVarName: input.envVarName,
          targetEnv: input.targetEnv,
          disableRawRecording: true,
          status: 'pending',
          expiresAt: input.ttlMs,
          createdAt: 0,
          updatedAt: 0,
        },
      };
    },
    async revokeVaultRequest(handleId) {
      return {
        handle: {
          handleId,
          label: 'noop',
          purpose: 'noop',
          consumerId: 'noop',
          consumerKind: 'mcp_server',
          envVarName: 'NOOP_VAR',
          targetEnv: 'windows',
          disableRawRecording: true,
          status: 'revoked',
          expiresAt: 0,
          createdAt: 0,
          updatedAt: 0,
        },
      };
    },
    async upsertMcpServer(input) {
      return { server: { ...input, updatedAt: 0 } };
    },
    async invokeMcpTool() {
      return {
        allowed: false,
        blocker: 'server_not_found',
        outputSummary: null,
        envKeysPassed: [],
      };
    },
    async registerPlugin(input) {
      return {
        plugin: {
          pluginId: input.pluginId,
          displayName: input.displayName,
          version: input.version,
          declarativeOnly: input.declarativeOnly,
          sandboxedHostAvailable: input.sandboxedHostAvailable,
          allowedTools: [...input.allowedTools],
          active: input.active,
          updatedAt: 0,
        },
        block: input.blocks?.[0] ?? null,
        allowed: true,
        blocker: null,
      };
    },
    async runPluginBlockAction() {
      return { plugin: null, block: null, allowed: false, blocker: 'plugin_revoked' };
    },
  };
}

export function resolveExtensibilityIpc(props: ResolvableShellIpcProps): ExtensibilitySessionIpc {
  if (props.extensibilityIpc) {
    return props.extensibilityIpc;
  }
  if ('listExtensibility' in props.ipc && 'upsertComputerUseGrant' in props.ipc) {
    return props.ipc;
  }
  return createNoopExtensibilityIpc();
}

export function createNoopAutomationIpc(): AutomationSessionIpc {
  return {
    async listAutomation() {
      return {
        pairedClients: [],
        workerLeases: [],
        workflows: [],
        workflowRuns: [],
        schedules: [],
        occurrences: [],
        bridgeBindings: [],
        bridgeEvents: [],
      };
    },
    async pairClient() {
      return { client: null, allowed: false, blocker: 'local_confirmation_required' };
    },
    async revokeClient() {
      return { client: null, allowed: false, blocker: 'client_not_found' };
    },
    async sendPairedCommand(input) {
      return {
        clientId: input.clientId,
        allowed: false,
        cursor: input.cursor,
        blocker: 'client_revoked_or_unknown',
      };
    },
    async createWorkerLease(input) {
      return {
        lease: {
          leaseId: input.leaseId,
          workerId: input.workerId,
          jobId: input.jobId,
          epoch: input.epoch,
          baseOid: input.baseOid,
          patchDigest: input.patchDigest,
          artifactManifestDigest: input.artifactManifestDigest,
          localAuthForwarded: false,
          status: 'leased',
          diffPreview: null,
          blocker: null,
          expiresAt: input.ttlMs,
          updatedAt: 0,
        },
        allowed: true,
        blocker: null,
      };
    },
    async reconcileWorkerLease() {
      return { lease: null, allowed: false, blocker: 'lease_not_found' };
    },
    async upsertWorkflow(input) {
      return {
        workflow: { ...input, steps: [...input.steps], updatedAt: 0 },
        run: null,
        allowed: true,
        blocker: null,
      };
    },
    async startWorkflowRun() {
      return {
        workflow: null,
        run: null,
        allowed: false,
        blocker: 'workflow_not_found_or_inactive',
      };
    },
    async upsertSchedule(input) {
      return {
        schedule: { ...input, lastEvaluatedAt: null, updatedAt: 0 },
        occurrences: [],
        allowed: true,
        blocker: null,
      };
    },
    async evaluateSchedules() {
      return { schedule: null, occurrences: [], allowed: true, blocker: null };
    },
    async upsertBridgeBinding(input) {
      return {
        binding: { ...input, allowedCommands: [...input.allowedCommands], updatedAt: 0 },
        event: null,
        allowed: true,
        blocker: null,
      };
    },
    async dispatchBridgeCommand() {
      return {
        binding: null,
        event: null,
        allowed: false,
        blocker: 'unverified_or_inactive_binding',
      };
    },
  };
}

export function resolveAutomationIpc(props: ResolvableShellIpcProps): AutomationSessionIpc {
  if (props.automationIpc) {
    return props.automationIpc;
  }
  if ('listAutomation' in props.ipc && 'pairClient' in props.ipc) {
    return props.ipc;
  }
  return createNoopAutomationIpc();
}

export function createNoopQualificationIpc(): QualificationSessionIpc {
  return {
    async getQualificationStatus() {
      return {
        schemaVersion: 11,
        protocolVersion: 1,
        backups: [],
        updateState: null,
        latestBenchmark: null,
      };
    },
    async createBackup(input) {
      return {
        backup: {
          backupId: input.backupId,
          filePath: `${input.targetDir}/${input.backupId}.sqlite`,
          schemaVersion: 11,
          sha256: 'a'.repeat(64),
          byteLength: 4096,
          createdAt: 0,
          verified: true,
        },
        restoredFromId: null,
        allowed: true,
        blocker: null,
      };
    },
    async restoreBackup() {
      return {
        backup: null,
        restoredFromId: null,
        allowed: false,
        blocker: 'backup_not_found',
      };
    },
    async stageUpdate(input) {
      return {
        updateState: {
          updateId: input.updateId,
          targetVersion: input.targetVersion,
          protocolVersion: input.protocolVersion,
          artifactSha256: input.artifactSha256,
          status: input.deferUntilDrain ? 'deferred_until_drain' : 'rejected',
          blocker: input.deferUntilDrain ? null : 'invalid_signature',
          activeJobCount: input.activeJobCount,
          stagedPath: null,
          updatedAt: 0,
        },
        allowed: input.deferUntilDrain,
        blocker: input.deferUntilDrain ? null : 'invalid_signature',
      };
    },
    async runBenchmark(input) {
      return {
        report: {
          benchmarkId: input.benchmarkId,
          runtimeVersion: 'noop',
          platform: 'win32',
          arch: 'x64',
          corpusDocs: input.corpusDocs,
          warmFtsMs: 0.1,
          coldFtsMs: 0.5,
          cjkChineseHits: 1,
          cjkJapaneseHits: 1,
          streamP50Ms: 0.1,
          streamP95Ms: 0.2,
          streamP99Ms: 0.3,
          ipcBytes: 1024,
          queuePeak: 1,
          measuredAt: 0,
        },
        allowed: true,
        blocker: null,
      };
    },
  };
}

export function resolveQualificationIpc(props: ResolvableShellIpcProps): QualificationSessionIpc {
  if (props.qualificationIpc) {
    return props.qualificationIpc;
  }
  if ('getQualificationStatus' in props.ipc && 'runBenchmark' in props.ipc) {
    return props.ipc;
  }
  return createNoopQualificationIpc();
}

export function createNoopContextIpc(): ContextSessionIpc {
  let currentSettings = { ...DEFAULT_CONTEXT_SETTINGS };
  return {
    async getContextSettings() {
      return { settings: currentSettings };
    },
    async updateContextSettings(settings) {
      currentSettings = settings;
      return { settings: currentSettings };
    },
    async getContextStats() {
      return { totalEntries: 0, totalTokensSaved: 0, compactionCheckpoints: 0, byNamespace: [] };
    },
    async clearContextCache() {
      return { totalEntries: 0, totalTokensSaved: 0, compactionCheckpoints: 0, byNamespace: [] };
    },
    async preflightSwitch(input) {
      return {
        threadId: input.threadId,
        transitionKind: 'same_model',
        mode: currentSettings.switchReplayMode,
        budgetTokens: currentSettings.switchBudgetTokens,
        estimatedReplayTokens: 0,
        rawHistoryTokens: 0,
        tokensSavedEstimate: 0,
        hasCompactionCheckpoint: false,
        uncompactedTokens: 0,
        canCompactNow: false,
        astFileCount: 0,
      };
    },
    async runCompaction(threadId) {
      return {
        threadId,
        compacted: false,
        checkpointId: null,
        summaryTokens: 0,
        sourceTokens: 0,
        reason: 'too_few_turns',
      };
    },
  };
}

export function resolveContextIpc(props: ResolvableShellIpcProps): ContextSessionIpc {
  if (props.contextIpc) {
    return props.contextIpc;
  }
  if ('getContextSettings' in props.ipc && 'getContextStats' in props.ipc) {
    return props.ipc;
  }
  return createNoopContextIpc();
}

export function resolveOptionalToolsIpc(
  props: ResolvableShellIpcProps,
): OptionalToolsSessionIpc | undefined {
  if (props.optionalToolsIpc) {
    return props.optionalToolsIpc;
  }
  if ('probeOptionalTool' in props.ipc && 'installOptionalTool' in props.ipc) {
    return props.ipc;
  }
  return undefined;
}
