import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { OptionalToolSpec } from '@usagii/shared';
import { decodeMessage, encodeMessage, PROTOCOL_VERSION } from '@usagii/shared';
import {
  AgentBrowserDriver,
  BrowserCdpClient,
  type CdpSocketLike,
  loadPlaywrightCoreModule,
  PlaywrightCdpDriver,
} from '../src/browser';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { EnginePipeServer } from '../src/pipe-server';
import { PreviewTargetRegistry } from '../src/preview/target-registry';
import {
  DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS,
  getGatedBrowserToolSchemas,
  OptionalToolsService,
  PLAYWRIGHT_TOOL_SCHEMAS,
  runWithJitInstallGate,
  ToolManager,
} from '../src/tools';

class FakeCdpWebSocket implements CdpSocketLike {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: string | ArrayBuffer | Uint8Array }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  readonly sent: Array<{ id: number; method: string; params: Record<string, unknown> }> = [];

  openNow(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  send(raw: string): void {
    const msg = JSON.parse(raw) as { id: number; method: string; params: Record<string, unknown> };
    this.sent.push(msg);
    queueMicrotask(() => {
      this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: {} }) });
    });
  }

  emitEvent(method: string, params: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify({ method, params }) });
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe('Split browser automation architecture', () => {
  test('BrowserCdpClient speaks JSON-RPC over native WebSocket without playwright-core, preserves radar on reconnect, and enforces R10 isolation', async () => {
    const sockets: FakeCdpWebSocket[] = [];
    const client = new BrowserCdpClient({
      maxFindings: 5,
      fetchJson: async (url) => {
        expect(url).toBe('http://127.0.0.1:9333/json/list');
        return [
          {
            type: 'page',
            url: 'https://tauri.localhost/',
            webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/main',
          },
          {
            type: 'page',
            url: 'http://127.0.0.1:5173/',
            webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/preview-1',
          },
        ];
      },
      createSocket: (url) => {
        expect(url).toBe('ws://127.0.0.1:9333/devtools/page/preview-1');
        const ws = new FakeCdpWebSocket();
        sockets.push(ws);
        queueMicrotask(() => ws.openNow());
        return ws;
      },
    });

    // Rejects trusted dev shell port 1420 and trusted shell origin URLs.
    await expect(client.connect(1420)).rejects.toMatchObject({ code: 'forbidden_target' });
    await expect(
      client.connect(9333, {
        wsUrl: 'ws://127.0.0.1:9333/devtools/page/bad',
        targetUrl: 'https://tauri.localhost/app',
      }),
    ).rejects.toMatchObject({ code: 'forbidden_target' });

    await client.connect(9333);
    expect(sockets).toHaveLength(1);
    const sock1 = sockets[0];
    expect(sock1).toBeDefined();

    await client.setDeviceMetricsOverride({
      width: 390,
      height: 844,
      deviceScaleFactor: 3,
      mobile: true,
      scale: 0.75,
      screenWidth: 800,
      screenHeight: 900,
      positionX: 205,
    });
    expect(sock1?.sent.at(-1)?.method).toBe('Emulation.setDeviceMetricsOverride');
    expect(sock1?.sent.at(-1)?.params.positionX).toBe(205);

    const frames: Array<{ data: string; sessionId: number; metadata?: Record<string, unknown> }> =
      [];
    await client.startScreencast(
      { format: 'jpeg', quality: 60, maxWidth: 200, maxHeight: 225, everyNthFrame: 2 },
      (frame) => frames.push(frame),
    );
    expect(sock1?.sent.at(-1)?.method).toBe('Page.startScreencast');

    sock1?.emitEvent('Page.screencastFrame', { sessionId: 42, data: 'aGVsbG8=' });
    await Promise.resolve();
    expect(frames).toEqual([{ data: 'aGVsbG8=', sessionId: 42, metadata: undefined }]);
    expect(
      sock1?.sent.some((m) => m.method === 'Page.screencastFrameAck' && m.params.sessionId === 42),
    ).toBe(true);

    await client.dispatchWheel({ x: 180, y: 240, deltaX: 0, deltaY: 120 });
    expect(sock1?.sent.at(-1)).toMatchObject({
      method: 'Input.dispatchMouseEvent',
      params: { type: 'mouseWheel', x: 180, y: 240, deltaX: 0, deltaY: 120 },
    });

    await client.enablePassiveRadar();
    const liveConsole: string[] = [];
    const liveNetwork: Array<{
      status: number;
      failed: boolean;
      durationMs: number;
      method: string;
    }> = [];
    client.onConsole((f) => liveConsole.push(f.text));
    client.onNetwork((n) =>
      liveNetwork.push({
        status: n.status,
        failed: n.failed,
        durationMs: n.durationMs,
        method: n.method,
      }),
    );

    sock1?.emitEvent('Runtime.consoleAPICalled', {
      type: 'error',
      args: [{ value: 'Unhandled' }, { value: { nested: 1 } }],
    });
    sock1?.emitEvent('Network.requestWillBeSent', {
      requestId: 'req-1',
      request: { method: 'POST' },
      timestamp: 100.0,
    });
    sock1?.emitEvent('Network.responseReceived', {
      requestId: 'req-1',
      timestamp: 100.25,
      response: { url: 'http://127.0.0.1:5173/api', status: 500 },
    });

    expect(liveConsole).toEqual(['Unhandled {"nested":1}']);
    expect(liveNetwork).toEqual([{ status: 500, failed: true, durationMs: 250, method: 'POST' }]);

    // Reconnect preserves subscriber callbacks and re-wires internal passive radar handlers.
    await client.connect(9333);
    expect(sockets).toHaveLength(2);
    const sock2 = sockets[1];
    await client.enablePassiveRadar();
    sock2?.emitEvent('Network.loadingFailed', {
      requestId: 'req-2',
      url: 'http://127.0.0.1:5173/down',
    });
    expect(liveNetwork).toHaveLength(2);
    expect(liveNetwork[1]).toMatchObject({ status: 0, failed: true });

    const drained = client.drainFindings();
    expect(drained.console).toHaveLength(1);
    expect(drained.network).toHaveLength(2);

    await client.stopScreencast();
    await client.dispose();
  });

  test('AgentBrowserDriver routes primary agent commands through agent-browser --cdp <port> --pin-tab with -- guard and cleans up multiple routes', async () => {
    const calls: Array<readonly string[]> = [];
    const driver = new AgentBrowserDriver({
      binaryPath: 'agent-browser',
      runCommand: async (cmd) => {
        calls.push(cmd);
        return { exitCode: 0, stdout: '1 passed', stderr: '' };
      },
    });
    await driver.connect(9444);

    // Leading-flag injection rejected by schema.
    await expect(
      driver.runTestSuite({
        suitePath: '--cdp=9222',
        timeoutMs: 10_000,
      }),
    ).rejects.toThrow();

    // Trusted shell targetUrl rejected.
    await expect(
      driver.runTestSuite({
        suitePath: 'e2e/smoke.spec.ts',
        targetUrl: 'https://tauri.localhost/',
        timeoutMs: 10_000,
      }),
    ).rejects.toThrow();

    const result = await driver.runTestSuite({
      suitePath: 'e2e/smoke.spec.ts',
      targetUrl: 'http://127.0.0.1:5173/',
      timeoutMs: 10_000,
    });
    expect(result.passed).toBe(true);
    expect(result.driver).toBe('agent-browser');
    expect(calls[0]).toEqual([
      'agent-browser',
      '--cdp',
      '9444',
      '--pin-tab',
      'test',
      '--url',
      'http://127.0.0.1:5173/',
      '--',
      'e2e/smoke.spec.ts',
    ]);

    const unroute1 = await driver.mockRoute({
      urlPattern: '**/api/one',
      status: 200,
      contentType: 'application/json',
      body: '{"n":1}',
    });
    const unroute2 = await driver.mockRoute({
      urlPattern: '**/api/two',
      status: 200,
      contentType: 'application/json',
      body: '{"n":2}',
    });
    await unroute1();
    await unroute2();
    expect(calls.some((c) => c.includes('**/api/one') && c.includes('unroute'))).toBe(true);
    expect(calls.some((c) => c.includes('**/api/two') && c.includes('unroute'))).toBe(true);

    await driver.dispose();
  });

  test('ToolManager skips boot probing, deduplicates installs, pins version with --ignore-scripts, enforces path containment, persists to SQLite, and loads PlaywrightCdpDriver safely', async () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);

    const toolsRoot = makeTempDir('usagii-tools-');
    const executedCommands: Array<{ cmd: readonly string[]; cwd: string }> = [];
    let activeRoutesCount = 0;

    const manager = new ToolManager({
      db,
      toolsRootDir: toolsRoot,
      bunPath: 'bun',
      runCommand: async (cmd, cwd) => {
        executedCommands.push({ cmd, cwd });
        await new Promise((r) => setTimeout(r, 15));
        const pkgDir = join(cwd, 'node_modules', 'playwright-core');
        mkdirSync(pkgDir, { recursive: true });
        writeFileSync(
          join(pkgDir, 'package.json'),
          JSON.stringify({ name: 'playwright-core', version: '1.63.0', main: 'index.js' }),
          'utf8',
        );
        writeFileSync(
          join(pkgDir, 'index.js'),
          `export const chromium = {
            executablePath: () => '',
            launch: async () => { throw new Error('unused'); },
            connectOverCDP: async (endpointURL) => {
              const shellPage = {
                url: () => 'https://tauri.localhost/',
                goto: async () => undefined,
                setViewportSize: async () => undefined,
                screenshot: async () => new Uint8Array(),
                evaluate: async () => null,
                route: async () => undefined,
                unroute: async () => undefined,
                on: () => undefined,
              };
              const previewPage = {
                url: () => endpointURL,
                goto: async () => undefined,
                setViewportSize: async () => undefined,
                screenshot: async () => new Uint8Array(),
                evaluate: async () => null,
                route: async () => undefined,
                unroute: async () => undefined,
                on: () => undefined,
              };
              const ctx = { pages: () => [shellPage, previewPage], newPage: async () => previewPage, close: async () => undefined };
              return { contexts: () => [ctx], newContext: async () => ctx, version: () => '1.63.0', close: async () => undefined };
            },
          };`,
          'utf8',
        );
        return { exitCode: 0, stdout: 'installed playwright-core@1.63.0', stderr: '' };
      },
    });

    // Zero eager boot probe!
    expect(manager.wasProbed('playwright-core')).toBe(false);
    expect(manager.getCachedSpec('playwright-core')?.status).toBe('not_installed');

    const firstProbe = await manager.probe('playwright-core');
    expect(manager.wasProbed('playwright-core')).toBe(true);
    expect(firstProbe.status).toBe('not_installed');

    // Gating omits Playwright schemas before installation.
    const gatedBefore = await getGatedBrowserToolSchemas({
      toolManager: manager,
      playwrightEnabledInProfile: true,
    });
    expect(gatedBefore.map((t) => t.name)).toEqual(
      DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS.map((t) => t.name),
    );

    // Trigger JIT install pause card and verify concurrent dedupe during install.
    const emittedPayloads: Array<{
      toolId: string;
      sizeEstimateMb: number;
      status: string;
      installPathHint?: string;
    }> = [];
    const cdpUrls: string[] = [];
    const outcome = await runWithJitInstallGate({
      toolManager: manager,
      toolId: 'playwright-core',
      requestedCapability: 'browser.playwright.mock_route',
      onEmitJitCard: async (payload) => {
        emittedPayloads.push(payload);
        // Should never leak host filesystem paths onto model/block payload.
        expect(payload.installPathHint).toBeUndefined();
        return 'install';
      },
      execute: async (spec: OptionalToolSpec) => {
        expect(spec.status).toBe('ready');
        if (!spec.entryPath) throw new Error('expected resolved entryPath');
        const pwMod = await loadPlaywrightCoreModule(spec.entryPath, undefined, {
          allowedRootDir: toolsRoot,
        });
        expect(typeof pwMod.chromium.connectOverCDP).toBe('function');

        // Refuses path traversal outside allowedRootDir.
        const outsideFile = join(makeTempDir('usagii-outside-'), 'evil.js');
        writeFileSync(outsideFile, 'export const chromium = { connectOverCDP: async () => ({}) };');
        await expect(
          loadPlaywrightCoreModule(outsideFile, undefined, { allowedRootDir: toolsRoot }),
        ).rejects.toMatchObject({ code: 'forbidden_target' });

        // Refuses running without a real suite executor rather than faking a pass.
        const noRunnerDriver = new PlaywrightCdpDriver({
          resolveEntryPath: () => manager.resolveEntryPath('playwright-core'),
          allowedRootDir: toolsRoot,
        });
        await noRunnerDriver.connect(9555);
        await expect(
          noRunnerDriver.runTestSuite({ suitePath: 'e2e/health.spec.ts', timeoutMs: 5_000 }),
        ).rejects.toThrow('refusing to report an unexecuted pass');
        await noRunnerDriver.dispose();

        // Filters out shell page (`https://tauri.localhost/`) and binds exclusively via PreviewTargetRegistry.
        const registry = new PreviewTargetRegistry();
        registry.registerIsolatedWebView2({
          targetId: 'preview-9555',
          label: 'Preview',
          url: 'http://127.0.0.1:5173/',
          isolationVerdict: 'proven',
          pipeName: '\\\\.\\pipe\\usagii-preview-test',
          attachNonce: 'nonce-1',
        });

        const driver = new PlaywrightCdpDriver({
          resolveEntryPath: () => manager.resolveEntryPath('playwright-core'),
          allowedRootDir: toolsRoot,
          runSuite: async ({ request, cdpPort, page }) => {
            expect(page.url()).not.toContain('tauri.localhost');
            cdpUrls.push(`http://127.0.0.1:${cdpPort}`);
            return {
              passed: true,
              total: 1,
              passedCount: 1,
              failedCount: 0,
              durationMs: 12,
              output: `ran ${request.suitePath}`,
            };
          },
        });
        await driver.connect(9555, { registry, targetId: 'preview-9555', ownerId: 'pw-owner' });
        const unroute = await driver.mockRoute({
          urlPattern: '**/api/health',
          status: 200,
          contentType: 'application/json',
          body: '{"ok":true}',
        });
        activeRoutesCount += 1;
        const res = await driver.runTestSuite({
          suitePath: 'e2e/health.spec.ts',
          timeoutMs: 15_000,
        });
        await unroute();
        activeRoutesCount -= 1;
        await driver.dispose();
        expect(registry.getTarget('preview-9555')?.attachedBy).toBeNull();
        return res;
      },
    });

    expect(emittedPayloads).toHaveLength(1);
    expect(emittedPayloads[0]).toMatchObject({ toolId: 'playwright-core', sizeEstimateMb: 13 });
    expect(outcome.status).toBe('completed');
    if (outcome.status === 'completed') {
      expect(outcome.pausedForInstall).toBe(true);
      expect(outcome.result.passed).toBe(true);
    }
    expect(activeRoutesCount).toBe(0);
    expect(cdpUrls).toEqual(['http://127.0.0.1:9555']);

    // Pinned version + --ignore-scripts, never runs `playwright install`.
    expect(executedCommands).toHaveLength(1);
    expect(executedCommands[0]?.cmd).toEqual([
      'bun',
      'add',
      '--ignore-scripts',
      'playwright-core@1.63.0',
    ]);
    expect(executedCommands[0]?.cwd).toBe(join(toolsRoot, 'playwright-core'));
    expect(
      executedCommands.some((c) => c.cmd.includes('install') && c.cmd.includes('playwright')),
    ).toBe(false);

    // Unanswered JIT install card times out to 'cancelled' cleanly instead of hanging forever.
    const timedOutOutcome = await runWithJitInstallGate({
      toolManager: new ToolManager({ toolsRootDir: makeTempDir('usagii-never-') }),
      toolId: 'playwright-core',
      requestedCapability: 'browser.playwright.run_test_suite',
      decisionTimeoutMs: 25,
      onEmitJitCard: () => new Promise(() => undefined),
      execute: async () => 'unreachable',
    });
    expect(timedOutOutcome).toEqual({ status: 'cancelled', pausedForInstall: true });

    // Persisted in SQLite `installed_tools` across a fresh ToolManager instance.
    const row = db
      .query<{ tool_id: string; status: string; version: string }, [string]>(
        'SELECT tool_id, status, version FROM installed_tools WHERE tool_id = ?1',
      )
      .get('playwright-core');
    expect(row).toEqual({ tool_id: 'playwright-core', status: 'ready', version: '1.63.0' });

    const freshManager = new ToolManager({ db, toolsRootDir: toolsRoot });
    const gatedAfterReady = await getGatedBrowserToolSchemas({
      toolManager: freshManager,
      playwrightEnabledInProfile: true,
    });
    expect(gatedAfterReady.map((t) => t.name)).toEqual([
      ...DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS.map((t) => t.name),
      ...PLAYWRIGHT_TOOL_SCHEMAS.map((t) => t.name),
    ]);
    const gatedWhenDisabled = await getGatedBrowserToolSchemas({
      toolManager: freshManager,
      playwrightEnabledInProfile: false,
    });
    expect(gatedWhenDisabled.map((t) => t.name)).toEqual(
      DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS.map((t) => t.name),
    );

    // Workspace fallback is strictly ignored unless `trustWorkspace: true`, and rejects `main` path traversal.
    const workspaceDir = makeTempDir('usagii-ws-');
    const wsPkg = join(workspaceDir, 'node_modules', 'playwright-core');
    mkdirSync(wsPkg, { recursive: true });
    writeFileSync(
      join(wsPkg, 'package.json'),
      JSON.stringify({ name: 'playwright-core', version: '1.64.0', main: 'index.js' }),
    );
    writeFileSync(
      join(wsPkg, 'index.js'),
      'export const chromium = { connectOverCDP: async () => ({}) };',
    );
    const wsManager = new ToolManager({ toolsRootDir: makeTempDir('usagii-empty-tools-') });
    const untrustedProbe = await wsManager.probe('playwright-core', { workspaceDir });
    expect(untrustedProbe.status).toBe('not_installed');

    const trustedProbe = await wsManager.probe('playwright-core', {
      workspaceDir,
      trustWorkspace: true,
    });
    expect(trustedProbe.status).toBe('ready');
    expect(trustedProbe.version).toBe('1.64.0');

    db.close();
  });

  test('engine bundler excludes playwright-core and ZERO files in packages/engine/src contain static playwright-core imports', () => {
    const repoRoot = resolve(import.meta.dir, '..', '..', '..');
    const buildScript = readFileSync(join(repoRoot, 'scripts', 'build-engine.ts'), 'utf8');
    expect(buildScript).toContain("'--external'");
    expect(buildScript).toContain("'playwright-core'");

    const engineSrcFiles = collectTsFiles(join(repoRoot, 'packages', 'engine', 'src'));
    expect(engineSrcFiles.length).toBeGreaterThan(20);
    for (const file of engineSrcFiles) {
      const content = readFileSync(file, 'utf8');
      expect(content).not.toMatch(/\bfrom\s+['"]playwright-core(?:\/[^'"]*)?['"]/);
      expect(content).not.toMatch(/\brequire\(\s*['"]playwright-core(?:\/[^'"]*)?['"]\s*\)/);
      expect(content).not.toMatch(/\bimport\(\s*['"]playwright-core(?:\/[^'"]*)?['"]\s*\)/);
    }
  });

  test('OptionalToolsService stays unprobed at boot, persists via SqliteWorkerClient, and gates schemas over protocol', async () => {
    const dbDir = makeTempDir('usagii-worker-tools-');
    const toolsRoot = makeTempDir('usagii-svc-tools-');
    const dbPath = join(dbDir, 'profile.sqlite');
    const worker = new SqliteWorkerClient();
    await worker.open(dbPath);
    try {
      const service = new OptionalToolsService({
        worker,
        toolManagerOptions: {
          toolsRootDir: toolsRoot,
          bunPath: 'bun',
          runCommand: async (_cmd, cwd) => {
            const pkgDir = join(cwd, 'node_modules', 'playwright-core');
            mkdirSync(pkgDir, { recursive: true });
            writeFileSync(
              join(pkgDir, 'package.json'),
              JSON.stringify({ name: 'playwright-core', version: '1.63.0', main: 'index.js' }),
            );
            writeFileSync(
              join(pkgDir, 'index.js'),
              'export const chromium = { connectOverCDP: async () => ({}) };',
            );
            return { exitCode: 0, stdout: 'installed', stderr: '' };
          },
        },
      });

      expect(service.toolManager.wasProbed('playwright-core')).toBe(false);

      const initialProbe = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'opt-1',
        type: 'tools.optional.probe',
        payload: { toolId: 'playwright-core' },
      });
      expect(initialProbe.type).toBe('tools.optional.state');
      if (initialProbe.type === 'tools.optional.state') {
        expect(initialProbe.payload.tool.status).toBe('not_installed');
      }

      const gatedBefore = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'opt-2',
        type: 'tools.optional.schemas.get',
        payload: { playwrightEnabled: true },
      });
      expect(gatedBefore.type).toBe('tools.optional.schemas');
      if (gatedBefore.type === 'tools.optional.schemas') {
        expect(gatedBefore.payload.schemas.map((s) => s.name)).toEqual(
          DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS.map((s) => s.name),
        );
      }

      const installedReply = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'opt-3',
        type: 'tools.optional.install',
        payload: { toolId: 'playwright-core' },
      });
      expect(installedReply.type).toBe('tools.optional.state');
      if (installedReply.type === 'tools.optional.state') {
        expect(installedReply.payload.tool.status).toBe('ready');
        expect(installedReply.payload.tool.version).toBe('1.63.0');
      }

      const persistedRow = await worker.installedToolsOp<{
        tool_id: string;
        status: string;
        version: string;
      } | null>('getTool', { toolId: 'playwright-core' });
      expect(persistedRow?.tool_id).toBe('playwright-core');
      expect(persistedRow?.status).toBe('ready');
      expect(persistedRow?.version).toBe('1.63.0');

      const gatedDisabled = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'opt-4',
        type: 'tools.optional.schemas.get',
        payload: { playwrightEnabled: false },
      });
      expect(gatedDisabled.type).toBe('tools.optional.schemas');
      if (gatedDisabled.type === 'tools.optional.schemas') {
        expect(gatedDisabled.payload.schemas.map((s) => s.name)).toEqual(
          DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS.map((s) => s.name),
        );
      }

      const gatedAfter = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'opt-5',
        type: 'tools.optional.schemas.get',
        payload: { playwrightEnabled: true },
      });
      expect(gatedAfter.type).toBe('tools.optional.schemas');
      if (gatedAfter.type === 'tools.optional.schemas') {
        expect(gatedAfter.payload.schemas.map((s) => s.name)).toEqual([
          ...DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS.map((s) => s.name),
          ...PLAYWRIGHT_TOOL_SCHEMAS.map((s) => s.name),
        ]);
      }

      // M4: Worker rejects unknown installedToolsOp methods instead of returning undefined.
      let unknownOpError: unknown;
      try {
        await worker.installedToolsOp('toString', {});
      } catch (err) {
        unknownOpError = err;
      }
      expect(unknownOpError).toBeInstanceOf(Error);
      expect((unknownOpError as Error).message).toContain('Unsupported installedToolsOp method');

      // M2 / H1: Route tools.optional.* over EnginePipeServer and reject untrusted workspaceDir/trustWorkspace wire fields.
      const pipeName = `\\\\.\\pipe\\usagii-opt-tools-${process.pid}-${Date.now()}`;
      const pipeServer = new EnginePipeServer({ pipeName, optionalTools: service });
      await pipeServer.listen();
      const socket = await new Promise<net.Socket>((resolveConn, rejectConn) => {
        const s = net.createConnection(pipeName);
        s.once('connect', () => resolveConn(s));
        s.once('error', rejectConn);
      });
      const pipeMessages: ReturnType<typeof decodeMessage>[] = [];
      const pipeWaiters: Array<(msg: ReturnType<typeof decodeMessage>) => void> = [];
      let pipeBuf = '';
      socket.on('data', (chunk) => {
        pipeBuf += chunk.toString('utf8');
        let nl = pipeBuf.indexOf('\n');
        while (nl !== -1) {
          const line = pipeBuf.slice(0, nl).trim();
          pipeBuf = pipeBuf.slice(nl + 1);
          if (line.length > 0) {
            const parsed = decodeMessage(line);
            const waiter = pipeWaiters.shift();
            if (waiter) waiter(parsed);
            else pipeMessages.push(parsed);
          }
          nl = pipeBuf.indexOf('\n');
        }
      });
      const nextPipeReply = () => {
        const queued = pipeMessages.shift();
        if (queued) return Promise.resolve(queued);
        return new Promise<ReturnType<typeof decodeMessage>>((resolveReply, rejectReply) => {
          const timer = setTimeout(
            () => rejectReply(new Error('timed out waiting for EnginePipeServer reply')),
            5000,
          );
          pipeWaiters.push((msg) => {
            clearTimeout(timer);
            resolveReply(msg);
          });
        });
      };

      try {
        socket.write(
          `${encodeMessage({
            v: PROTOCOL_VERSION,
            id: 'pipe-1',
            type: 'tools.optional.probe',
            payload: { toolId: 'playwright-core' },
          })}\n`,
        );
        const probeViaPipe = await nextPipeReply();
        expect(probeViaPipe.type).toBe('tools.optional.state');
        if (probeViaPipe.type === 'tools.optional.state') {
          expect(probeViaPipe.payload.tool.status).toBe('ready');
        }

        socket.write(
          `${JSON.stringify({
            v: PROTOCOL_VERSION,
            id: 'pipe-evil',
            type: 'tools.optional.probe',
            payload: {
              toolId: 'playwright-core',
              workspaceDir: 'C:\\evil',
              trustWorkspace: true,
            },
          })}\n`,
        );
        const maliciousViaPipe = await nextPipeReply();
        expect(maliciousViaPipe.type).toBe('error');
        if (maliciousViaPipe.type === 'error') {
          expect(maliciousViaPipe.payload.code).toBe('malformed');
        }
      } finally {
        if (!socket.destroyed && !socket.closed) {
          await new Promise<void>((resolveClose) => {
            socket.once('close', () => resolveClose());
            socket.end();
          });
        }
        await pipeServer.close();
      }
    } finally {
      await worker.close();
    }
  });

  test('ToolManager guards cache against stale async probe racing concurrent install (M1)', async () => {
    const toolsRoot = makeTempDir('usagii-race-tools-');
    let resolveDelayedRead!: () => void;
    const delayedRead = new Promise<null>((resolvePromise) => {
      resolveDelayedRead = () => resolvePromise(null);
    });

    let persistedSpec: OptionalToolSpec | undefined;
    const raceManager = new ToolManager({
      toolsRootDir: toolsRoot,
      bunPath: 'bun',
      store: {
        getTool: async () => delayedRead,
        upsertTool: async (spec) => {
          persistedSpec = spec;
        },
      },
      runCommand: async (_cmd, cwd) => {
        const pkgDir = join(cwd, 'node_modules', 'playwright-core');
        mkdirSync(pkgDir, { recursive: true });
        writeFileSync(
          join(pkgDir, 'package.json'),
          JSON.stringify({ name: 'playwright-core', version: '1.63.0', main: 'index.js' }),
        );
        writeFileSync(join(pkgDir, 'index.js'), 'export const chromium = {};');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });

    const pendingProbe = raceManager.probe('playwright-core');
    const installResult = await raceManager.install('playwright-core');
    expect(installResult.status).toBe('ready');

    // Now let the earlier probe resume; it must NOT clobber cache with 'not_installed'.
    resolveDelayedRead();
    const probeResult = await pendingProbe;
    expect(probeResult.status).toBe('ready');
    expect(raceManager.getCachedSpec('playwright-core')?.status).toBe('ready');
    expect(persistedSpec?.status).toBe('ready');
  });
});
