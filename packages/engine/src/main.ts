import { Database } from 'bun:sqlite';
import { dirname, join } from 'node:path';
import { probeInstalledHarnesses } from './acp/probe';
import { HarnessRegistry } from './acp/registry';
import { readEnv, readEnvWithLegacy } from './adapters/env-access';
import type { ActionArbitrator } from './ahp/arbitrator';
import { arbitratorLifecycle } from './ahp/engine-runtime';
import { type AhpService, startAhpService } from './ahp/service';
import { DiskBlobStore } from './blobs/disk-store';
import { createWorkerCacheBackend, LocalCache } from './cache/local-cache';
import { parseEngineArgs } from './cli-args';
import { ContextService } from './context/service';
import { createWorkerSubagentStore } from './db/subagent-store';
import { SqliteWorkerClient } from './db/worker-client';
import { ENGINE_VERSION } from './hello';
import { PrivateKeyPipeServer } from './ipc/private-key-server';
import { SkillsImportService } from './ipc/skills-import-service';
import { acquireEngineLock, EngineLockError } from './lock';
import { ExtensibilityService } from './m8/service';
import { AutomationService } from './m9/service';
import { QualificationService } from './m10/service';
import { runMcpSpawnBridge } from './orchestrator/mcp-spawn-bridge';
import { SUBAGENTS_ENV_OVERRIDE_VAR } from './orchestrator/subagent-gate';
import { SubagentOrchestrator } from './orchestrator/subagent-orchestrator';
import { ParallelFusionService } from './parallel/service';
import { EnginePipeServer } from './pipe-server';
import { BrowserTabsService } from './preview/browser-tabs-service';
import { ProcessLedgerStore, ProcessRunner } from './process/process-runner';
import { OPENROUTER_PROVIDER_ID, ProviderKeyStore } from './providers/key-store';
import { ProviderRegistryService } from './providers/service';
import { createAppearanceService } from './theme/appearance-service';
import { prepareProfilePath, resolveProfilePath } from './theme/profile-path';
import { OptionalToolsService } from './tools/service';
import { DurableChatService } from './turns/durable-chat';
import { WorkspaceService } from './workspace/service';

/** Exit code returned when another engine already holds the per-user lock (R3). */
export const EXIT_ALREADY_RUNNING = 42;

function sha256Hex(value: string): string {
  return new Bun.CryptoHasher('sha256').update(value).digest('hex');
}

async function main(): Promise<void> {
  const args = parseEngineArgs(process.argv.slice(2));
  if (args.version) {
    console.log(ENGINE_VERSION);
    return;
  }
  if (args.mcpSpawnBridge) {
    await runMcpSpawnBridge();
    return;
  }

  const pipeName = args.pipeName ?? readEnvWithLegacy('USAGII_PIPE_NAME');
  if (!pipeName) {
    console.error('usagii-engine: missing --pipe <name> (or USAGII_PIPE_NAME)');
    process.exit(2);
  }
  const lockName =
    args.lockName ??
    readEnvWithLegacy('USAGII_LOCK_NAME') ??
    `Local\\usagii-engine-${pipeName.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  let lock: ReturnType<typeof acquireEngineLock>;
  try {
    lock = acquireEngineLock(lockName);
  } catch (error) {
    if (error instanceof EngineLockError && error.code === 'already_running') {
      process.exit(EXIT_ALREADY_RUNNING);
    }
    console.error(
      `usagii-engine: lock failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }

  let worker: SqliteWorkerClient | undefined;
  let server: EnginePipeServer | undefined;
  let privateServer: PrivateKeyPipeServer | undefined;
  let ahp: AhpService | undefined;
  let arbitrator: ActionArbitrator | undefined;
  let chat: DurableChatService | undefined;
  let subagentOrchestrator: SubagentOrchestrator | undefined;
  let workspace: WorkspaceService | undefined;
  let extensibility: ExtensibilityService | undefined;
  let shutdown: Promise<never> | undefined;
  const closeAndExit = async (code: number): Promise<never> => {
    try {
      try {
        await privateServer?.close();
        await ahp?.close();
        await server?.close();
        await subagentOrchestrator?.abortAll();
        await chat?.abortAll();
        await extensibility?.abortAll('shutdown');
        await workspace?.disposeAll();
      } finally {
        chat?.clearAllKeys();
        extensibility?.dispose();
        await worker?.close();
      }
    } catch (error) {
      console.error(
        `usagii-engine: shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      code = 1;
    } finally {
      lock.release();
    }
    process.exit(code);
  };
  const stop = (code: number): Promise<never> => (shutdown ??= closeAndExit(code));
  const onSignal = () => {
    void stop(0);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    const path = resolveProfilePath(args.profileDb);
    prepareProfilePath(path);
    worker = new SqliteWorkerClient();
    const opened = await worker.open(path);
    if (shutdown) return;

    const userHint = readEnv('USERNAME') ?? readEnv('USER') ?? pipeName;
    const principalId = `principal-${sha256Hex(userHint).slice(0, 24)}`;
    const profileId = `profile-${sha256Hex(path).slice(0, 24)}`;
    const blobStore = new DiskBlobStore(join(dirname(path), 'blobs'));
    const registry = new HarnessRegistry();
    await probeInstalledHarnesses(registry);

    // One supervisor for every harness child; reap children orphaned by a previous crash first.
    const processRunner = new ProcessRunner({
      ledger: new ProcessLedgerStore(join(dirname(path), 'process-ledger.json')),
    });
    const orphansReaped = await processRunner.reapOrphans().catch(() => 0);
    if (orphansReaped > 0) {
      console.error(`usagii-engine: reaped ${orphansReaped} orphaned harness process(es)`);
    }

    const keyStore = new ProviderKeyStore();
    const localCache = new LocalCache({ backend: createWorkerCacheBackend(worker) });
    subagentOrchestrator = new SubagentOrchestrator({
      store: createWorkerSubagentStore(worker),
      releaseOrphanedClaims: false,
    });
    await subagentOrchestrator.startupMaintenance().catch((error: unknown) => {
      console.error(
        `usagii-engine: subagent startup maintenance failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    chat = new DurableChatService({
      processRunner,
      // Children get only the sanitized subset (PATH, SystemRoot, ...) of the daemon env.
      acpBaseEnv: process.env,
      worker,
      blobStore,
      // Unfinished legacy rewind roots outlive a restart, so admission still sees them.
      legacyRewindRootsPath: join(dirname(path), 'legacy-rewind-roots.json'),
      principalId,
      profileId,
      registry,
      keyStore,
      localCache,
      subagentOrchestrator,
      subagentBridgePipeName: pipeName,
      // The persisted `enableSubagents` setting gates subagents per turn; USAGII_SUBAGENTS=1 is a dev-only
      // force-on override (WSL turns never get the bridge).
      subagentBridgeEnvOverride: readEnvWithLegacy(SUBAGENTS_ENV_OVERRIDE_VAR) === '1',
      lifecycle: arbitratorLifecycle(() => arbitrator),
    });
    await chat.recover();
    const chatService = chat;
    workspace = new WorkspaceService({
      worker,
      onHunkReverted: (input) => chatService.recordHunkReverted(input),
    });
    const providers = new ProviderRegistryService({ worker, registry, keyStore, localCache });
    const context = new ContextService({ worker, localCache, chatDelegate: chat });
    const parallel = new ParallelFusionService({ worker });
    extensibility = new ExtensibilityService({ worker });
    const automation = new AutomationService({ worker });
    const qualification = new QualificationService({
      dbPath: path,
      schemaVersion: opened.schemaVersion,
      stageDir: join(dirname(path), 'updates'),
    });
    const browserTabs = new BrowserTabsService({ worker });
    const skillsImport = new SkillsImportService({
      principalId,
      // Short-lived second WAL connection; the worker already migrated the schema.
      openImportDb: () => {
        const db = new Database(path, { strict: true });
        db.run('PRAGMA busy_timeout = 5000');
        db.run('PRAGMA foreign_keys = ON');
        return db;
      },
    });
    const optionalTools = new OptionalToolsService({ worker });

    privateServer = new PrivateKeyPipeServer({
      pipeName,
      // Legacy v1 key frame: it always carried the OpenRouter provider key.
      onKey: (bytes) => chat?.installProviderKey(OPENROUTER_PROVIDER_ID, bytes) ?? false,
      onProviderKey: (frame) => {
        if (frame.op === 'stage-genui') {
          return Boolean(frame.key && chat?.stageGenUiSecret(frame.providerId, frame.key));
        }
        if (frame.op === 'set' && frame.key) {
          return chat?.installProviderKey(frame.providerId, frame.key) ?? false;
        }
        // Removing a key that is not held is still a successful acknowledgement.
        chat?.removeProviderKey(frame.providerId);
        return true;
      },
    });
    await privateServer.listen();

    ahp = await startAhpService({ dbPath: path, sessionId: profileId, pipeName, chat });
    arbitrator = ahp.arbitrator;

    server = new EnginePipeServer({
      pipeName,
      appearance: createAppearanceService({ store: worker }),
      chat,
      workspace,
      providers,
      parallel,
      extensibility,
      automation,
      qualification,
      browserTabs,
      context,
      optionalTools,
      skillsImport,
      onQuit: () => {
        void stop(0);
      },
    });
    await server.listen();
  } catch (error) {
    console.error(
      `usagii-engine: startup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    await stop(1);
  }
}

void main();

// Production runtime composition is exported for the single in-process entry;
// main above starts it with the existing CLI/env defaults.
export { startEngineRuntime } from './runtime';
