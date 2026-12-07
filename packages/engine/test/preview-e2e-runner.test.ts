import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type {
  BaselineKey,
  ConsoleFinding,
  DeviceDescriptor,
  DomAccessibilityNode,
  E2ERunResult,
  NetworkFinding,
  PreviewTargetInfo,
  TraceRetentionPolicy,
} from '@usagii/shared';

interface PreviewAutomationPage {
  navigate(url: string): Promise<{ frameId: string }>;
  applyDevice(device: DeviceDescriptor): Promise<{ recreated: boolean }>;
  captureScreenshot(): Promise<{ bytes: Uint8Array; width: number; height: number }>;
  evaluate<T>(expression: string): Promise<T>;
  getDomAccessibilitySnapshot(): Promise<readonly DomAccessibilityNode[]>;
  getScrollPosition(): Promise<{ scrollX: number; scrollY: number }>;
  setScrollPosition(x: number, y: number): Promise<void>;
  drainFindings(): {
    console: readonly ConsoleFinding[];
    network: readonly NetworkFinding[];
  };
  close(): Promise<void>;
}

interface DevServerLease {
  readonly worktreeId: string;
  readonly port: number;
  readonly url: string;
  readonly buildRevision: string;
  readonly ready: boolean;
}

interface DevServerLeasePort {
  acquireLease(input: {
    worktreeId: string;
    port: number;
    url: string;
    buildRevision: string;
    ready: boolean;
  }): DevServerLease;
  releaseLease(worktreeId: string): void;
  getLease(worktreeId: string): DevServerLease | undefined;
}

interface QueueCoordinator {
  enqueue<T>(
    lane: 'shell' | 'preview_user' | 'automation',
    targetId: string,
    fn: () => Promise<T>,
  ): Promise<T>;
  assertSameLane(
    expected: 'shell' | 'preview_user' | 'automation',
    actual: 'shell' | 'preview_user' | 'automation',
  ): void;
  recordUserScroll(targetId: string, scrollY: number): void;
  getUserScroll(targetId: string): number;
}

interface E2ERunOutcome {
  readonly result: E2ERunResult;
  readonly stageOrder: readonly string[];
  readonly navigationGeneration: number;
  readonly certificationDisclaimer: string;
}

interface E2ERunnerInstance {
  runFlow(input: {
    runId: string;
    worktreeId: string;
    targetId: string;
    diffRevision: string;
    expectedBuildRevision: string;
    device: DeviceDescriptor;
    targetUrl: string;
    page: PreviewAutomationPage;
    baselineKey: BaselineKey;
    retentionPolicy: TraceRetentionPolicy;
    actions: (page: PreviewAutomationPage) => Promise<boolean>;
    extraCanaries?: readonly string[];
    onStage?: (stage: string) => void;
  }): Promise<E2ERunOutcome>;
}

const devServerPath = '../src/preview/dev-server-port';
const queuePath = '../src/preview/queue-coordinator';
const runnerPath = '../src/preview/e2e-runner';
const presetsPath = '../src/preview/device-presets';
const playwrightPath = '../src/preview/playwright-controller';
const registryPath = '../src/preview/target-registry';
const artifactPath = '../src/preview/artifact-port';
const baselinesPath = '../src/preview/baselines';
const redactionPath = '../src/preview/trace-redaction';

function makeFakePage(opts?: {
  onNavigate?: (url: string) => Promise<void>;
  scrollStore?: { x: number; y: number };
}): PreviewAutomationPage {
  const scroll = opts?.scrollStore ?? { x: 0, y: 0 };
  let navCount = 0;
  return {
    async navigate(url) {
      navCount += 1;
      await opts?.onNavigate?.(url);
      return { frameId: `frame-${navCount}` };
    },
    async applyDevice() {
      return { recreated: false };
    },
    async captureScreenshot() {
      return {
        bytes: new Uint8Array([137, 80, 78, 71, navCount, 1, 2, 3]),
        width: 1280,
        height: 800,
      };
    },
    async evaluate<T>(expr: string) {
      return expr as unknown as T;
    },
    async getDomAccessibilitySnapshot() {
      return [];
    },
    async getScrollPosition() {
      return { scrollX: scroll.x, scrollY: scroll.y };
    },
    async setScrollPosition(x, y) {
      scroll.x = x;
      scroll.y = y;
    },
    drainFindings() {
      return {
        console: [{ level: 'log', text: 'ready', timestampMs: 1 }],
        network: [
          {
            url: 'http://127.0.0.1:4173/',
            method: 'GET',
            status: 200,
            failed: false,
            durationMs: 4,
          },
        ],
      };
    },
    async close() {},
  };
}

const RETENTION: TraceRetentionPolicy = {
  maxAgeMs: 86_400_000,
  maxTracesPerProfile: 20,
  maxTotalBytes: 10_000_000,
  requireRedactedBeforeExport: true,
};

const FONT_DIGEST = createHash('sha256').update('Segoe UI Variable,Cascadia Code').digest('hex');

describe('S5.11 Repeatable E2E runs, races, port collisions, concurrent scroll & pinned Chromium (RED until S5.15)', () => {
  test('executes exact R6 pipeline order and rejects dev-server port collisions across worktrees', async () => {
    const { InMemoryDevServerLeaseManager } = (await import(devServerPath)) as {
      InMemoryDevServerLeaseManager: new () => DevServerLeasePort;
    };
    const { PreviewQueueCoordinator } = (await import(queuePath)) as {
      PreviewQueueCoordinator: new () => QueueCoordinator;
    };
    const { E2ERunner } = (await import(runnerPath)) as {
      E2ERunner: new (deps: Record<string, unknown>) => E2ERunnerInstance;
    };
    const { getDevicePreset } = (await import(presetsPath)) as {
      getDevicePreset: (id: string) => DeviceDescriptor;
    };
    const { PreviewTargetRegistry } = (await import(registryPath)) as {
      PreviewTargetRegistry: new () => {
        registerIsolatedWebView2(i: Record<string, unknown>): PreviewTargetInfo;
      };
    };
    const { createPreviewBlobPort } = (await import(artifactPath)) as {
      createPreviewBlobPort: (fs: unknown, profile: string) => unknown;
    };
    const { BaselineStore } = (await import(baselinesPath)) as {
      BaselineStore: new () => unknown;
    };

    const leases = new InMemoryDevServerLeaseManager();
    leases.acquireLease({
      worktreeId: 'tree-a',
      port: 4173,
      url: 'http://127.0.0.1:4173/',
      buildRevision: 'build-101',
      ready: true,
    });

    // Worktree B claiming the same port 4173 must fail closed with port_collision!
    let collisionCode: string | undefined;
    try {
      leases.acquireLease({
        worktreeId: 'tree-b',
        port: 4173,
        url: 'http://127.0.0.1:4173/',
        buildRevision: 'build-202',
        ready: true,
      });
    } catch (err) {
      if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
        collisionCode = err.code;
      }
    }
    expect(collisionCode).toBe('port_collision');

    const registry = new PreviewTargetRegistry();
    registry.registerIsolatedWebView2({
      targetId: 'preview-1',
      label: 'Preview',
      url: 'http://127.0.0.1:4173/',
      isolationVerdict: 'proven',
      pipeName: '\\\\.\\pipe\\usagii-m5-test',
      attachNonce: 'nonce-12345678',
    });

    const mem = new Map<string, Uint8Array>();
    const fs = {
      writeTempAndRename(bytes: Uint8Array, name: string) {
        const digest = createHash('sha256').update(bytes).digest('hex');
        mem.set(digest, bytes.slice());
        return { ok: true, path: `mem://${name}` };
      },
      read: (digest: string) => mem.get(digest),
      operations: () => [],
    };
    const runner = new E2ERunner({
      registry,
      leases,
      queues: new PreviewQueueCoordinator(),
      blobs: createPreviewBlobPort(fs, 'profile-e2e'),
      baselines: new BaselineStore(),
      redactorMod: await import(redactionPath),
    });

    const desktop = getDevicePreset('desktop-1280');
    const outcome = await runner.runFlow({
      runId: 'run-1',
      worktreeId: 'tree-a',
      targetId: 'preview-1',
      diffRevision: 'diff-abc123',
      expectedBuildRevision: 'build-101',
      device: desktop,
      targetUrl: 'http://127.0.0.1:4173/app',
      page: makeFakePage(),
      baselineKey: {
        browserKind: 'webview2',
        browserBuild: '140.0.0.0',
        viewportWidth: desktop.viewportWidth,
        viewportHeight: desktop.viewportHeight,
        deviceScaleFactor: desktop.deviceScaleFactor,
        fontSetDigest: FONT_DIGEST,
        commitSha: 'e3c3934',
      },
      retentionPolicy: RETENTION,
      actions: async () => true,
    });

    expect(outcome.stageOrder).toEqual([
      'selectFlowAndTarget',
      'waitForKnownBuild',
      'applyDevice',
      'navigate',
      'actionsAndAssertions',
      'captureEvidence',
      'attachResult',
    ]);
    expect(outcome.result.runId).toBe('run-1');
    expect(outcome.result.diffRevision).toBe('diff-abc123');
    expect(outcome.result.buildRevision).toBe('build-101');
    expect(outcome.result.redacted).toBe(true);
    expect(outcome.result.timings.totalMs).toBeGreaterThanOrEqual(0);

    leases.releaseLease('tree-a');
    const releasedAcquire = leases.acquireLease({
      worktreeId: 'tree-b',
      port: 4173,
      url: 'http://127.0.0.1:4173/',
      buildRevision: 'build-202',
      ready: true,
    });
    expect(releasedAcquire.worktreeId).toBe('tree-b');
    leases.releaseLease('tree-b');
  });

  test('navigation race aborts stale run and concurrent user scroll stays isolated from automation', async () => {
    const { InMemoryDevServerLeaseManager } = (await import(devServerPath)) as {
      InMemoryDevServerLeaseManager: new () => DevServerLeasePort;
    };
    const { PreviewQueueCoordinator } = (await import(queuePath)) as {
      PreviewQueueCoordinator: new () => QueueCoordinator;
    };
    const { E2ERunner } = (await import(runnerPath)) as {
      E2ERunner: new (deps: Record<string, unknown>) => E2ERunnerInstance;
    };
    const { getDevicePreset } = (await import(presetsPath)) as {
      getDevicePreset: (id: string) => DeviceDescriptor;
    };
    const { PreviewTargetRegistry } = (await import(registryPath)) as {
      PreviewTargetRegistry: new () => {
        registerIsolatedWebView2(i: Record<string, unknown>): PreviewTargetInfo;
      };
    };
    const { createPreviewBlobPort } = (await import(artifactPath)) as {
      createPreviewBlobPort: (fs: unknown, profile: string) => unknown;
    };
    const { BaselineStore } = (await import(baselinesPath)) as {
      BaselineStore: new () => unknown;
    };

    const queues = new PreviewQueueCoordinator();
    let crossTalkCode: string | undefined;
    try {
      queues.assertSameLane('preview_user', 'automation');
    } catch (err) {
      if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
        crossTalkCode = err.code;
      }
    }
    expect(crossTalkCode).toBe('cross_talk_rejected');

    const leases = new InMemoryDevServerLeaseManager();
    leases.acquireLease({
      worktreeId: 'tree-race',
      port: 4174,
      url: 'http://127.0.0.1:4174/',
      buildRevision: 'build-race',
      ready: true,
    });
    const registry = new PreviewTargetRegistry();
    registry.registerIsolatedWebView2({
      targetId: 'preview-race',
      label: 'Preview race',
      url: 'http://127.0.0.1:4174/',
      isolationVerdict: 'proven',
      pipeName: '\\\\.\\pipe\\usagii-m5-race',
      attachNonce: 'nonce-race-1234',
    });

    const mem = new Map<string, Uint8Array>();
    const fs = {
      writeTempAndRename(bytes: Uint8Array, name: string) {
        const digest = createHash('sha256').update(bytes).digest('hex');
        mem.set(digest, bytes.slice());
        return { ok: true, path: `mem://${name}` };
      },
      read: (digest: string) => mem.get(digest),
      operations: () => [],
    };
    const runner = new E2ERunner({
      registry,
      leases,
      queues,
      blobs: createPreviewBlobPort(fs, 'profile-race'),
      baselines: new BaselineStore(),
      redactorMod: await import(redactionPath),
    });

    let releaseFirstNav: (() => void) | undefined;
    const firstNavStarted = new Promise<void>((resolve) => {
      const origMake = makeFakePage;
      void origMake;
      resolve();
    });
    void firstNavStarted;

    const slowPage = makeFakePage({
      onNavigate: (url) => {
        if (url.endsWith('/slow')) {
          return new Promise<void>((resolve) => {
            releaseFirstNav = resolve;
          });
        }
        return Promise.resolve();
      },
    });
    const fastPage = makeFakePage();
    const device = getDevicePreset('desktop-1280');
    const baseKey: BaselineKey = {
      browserKind: 'webview2',
      browserBuild: '140.0.0.0',
      viewportWidth: 1280,
      viewportHeight: 800,
      deviceScaleFactor: 1,
      fontSetDigest: FONT_DIGEST,
      commitSha: 'e3c3934',
    };

    const run1 = runner.runFlow({
      runId: 'run-slow',
      worktreeId: 'tree-race',
      targetId: 'preview-race',
      diffRevision: 'diff-1',
      expectedBuildRevision: 'build-race',
      device,
      targetUrl: 'http://127.0.0.1:4174/slow',
      page: slowPage,
      baselineKey: baseKey,
      retentionPolicy: RETENTION,
      actions: async () => true,
    });

    // Allow run1 to enter navigation, then start run2 which bumps navigationGeneration.
    await new Promise((r) => setTimeout(r, 15));
    await queues.enqueue('preview_user', 'preview-race', async () => {
      queues.recordUserScroll('preview-race', 640);
    });

    const run2 = runner.runFlow({
      runId: 'run-fast',
      worktreeId: 'tree-race',
      targetId: 'preview-race',
      diffRevision: 'diff-2',
      expectedBuildRevision: 'build-race',
      device,
      targetUrl: 'http://127.0.0.1:4174/fast',
      page: fastPage,
      baselineKey: baseKey,
      retentionPolicy: RETENTION,
      actions: async () => true,
    });

    releaseFirstNav?.();

    let raceCode: string | undefined;
    try {
      await run1;
    } catch (err) {
      if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
        raceCode = err.code;
      }
    }
    expect(raceCode).toBe('stale_navigation_generation');

    const winner = await run2;
    expect(winner.result.passed).toBe(true);
    expect(queues.getUserScroll('preview-race')).toBe(640);
  });

  test('runs real pinned Chromium with disposable profile, context recreation and independent label', async () => {
    const { launchPinnedChromiumTarget } = (await import(playwrightPath)) as {
      launchPinnedChromiumTarget: (opts: {
        targetId: string;
        label: string;
        initialUrl: string;
        initialDevice: DeviceDescriptor;
        registry: unknown;
        ownerId: string;
        headless?: boolean;
      }) => Promise<{
        target: PreviewTargetInfo;
        browserBuild: string;
        profileDir: string;
        page: PreviewAutomationPage;
        getContextCreateCount(): number;
        close(): Promise<void>;
      }>;
    };
    const { getDevicePreset } = (await import(presetsPath)) as {
      getDevicePreset: (id: string) => DeviceDescriptor;
    };
    const { PreviewTargetRegistry } = (await import(registryPath)) as {
      PreviewTargetRegistry: new () => unknown;
    };
    const { InMemoryDevServerLeaseManager } = (await import(devServerPath)) as {
      InMemoryDevServerLeaseManager: new () => DevServerLeasePort;
    };
    const { PreviewQueueCoordinator } = (await import(queuePath)) as {
      PreviewQueueCoordinator: new () => QueueCoordinator;
    };
    const { E2ERunner } = (await import(runnerPath)) as {
      E2ERunner: new (deps: Record<string, unknown>) => E2ERunnerInstance;
    };
    const { createPreviewBlobPort } = (await import(artifactPath)) as {
      createPreviewBlobPort: (fs: unknown, profile: string) => unknown;
    };
    const { BaselineStore } = (await import(baselinesPath)) as {
      BaselineStore: new () => unknown;
    };

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === '/mobile') {
          return new Response(
            '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="height:3000px"><button data-testid="go">Tap</button><script>console.info("mobile ready");</script></body></html>',
            { headers: { 'content-type': 'text/html' } },
          );
        }
        return new Response(
          '<!doctype html><html><body style="height:2000px"><h1 data-testid="hero">Desktop</h1></body></html>',
          { headers: { 'content-type': 'text/html' } },
        );
      },
    });

    const serverPort = server.port ?? 0;
    expect(serverPort).toBeGreaterThan(0);

    const registry = new PreviewTargetRegistry();
    const desktop = getDevicePreset('desktop-1280');
    const mobile = getDevicePreset('android-pixel-emulated');
    const { rotateDeviceDescriptor } = (await import(presetsPath)) as {
      rotateDeviceDescriptor: (d: DeviceDescriptor) => DeviceDescriptor;
    };
    let handle: Awaited<ReturnType<typeof launchPinnedChromiumTarget>>;
    try {
      handle = await launchPinnedChromiumTarget({
        targetId: 'chromium-e2e-1',
        label: 'Pinned Chromium',
        initialUrl: `http://127.0.0.1:${serverPort}/`,
        initialDevice: desktop,
        registry,
        ownerId: 'e2e-suite',
        headless: true,
      });
    } catch (error) {
      void server.stop(true);
      // Playwright's pinned Chromium is not installed here (e.g. a hosted CI runner): nothing to certify.
      if (
        error instanceof Error &&
        error.message.startsWith('pinned chromium executable missing')
      ) {
        console.warn(`skipped: ${error.message}`);
        return;
      }
      throw error;
    }

    try {
      expect(handle.target.certificationKind).toBe('independent_chromium_fidelity');
      expect(handle.target.isWebView2Certification).toBe(false);
      expect(handle.target.isRealDeviceCertification).toBe(false);
      expect(handle.target.disposableProfile).toBe(true);

      const mem = new Map<string, Uint8Array>();
      const fs = {
        writeTempAndRename(bytes: Uint8Array, name: string) {
          const digest = createHash('sha256').update(bytes).digest('hex');
          mem.set(digest, bytes.slice());
          return { ok: true, path: `mem://${name}` };
        },
        read: (digest: string) => mem.get(digest),
        operations: () => [],
      };
      const leases = new InMemoryDevServerLeaseManager();
      leases.acquireLease({
        worktreeId: 'tree-chromium',
        port: serverPort,
        url: `http://127.0.0.1:${serverPort}/`,
        buildRevision: 'build-real-1',
        ready: true,
      });

      const runner = new E2ERunner({
        registry,
        leases,
        queues: new PreviewQueueCoordinator(),
        blobs: createPreviewBlobPort(fs, 'profile-real-chromium'),
        baselines: new BaselineStore(),
        redactorMod: await import(redactionPath),
      });

      const outcome = await runner.runFlow({
        runId: 'run-chromium-1',
        worktreeId: 'tree-chromium',
        targetId: 'chromium-e2e-1',
        diffRevision: 'diff-chromium-1',
        expectedBuildRevision: 'build-real-1',
        device: mobile,
        targetUrl: `http://127.0.0.1:${serverPort}/mobile`,
        page: handle.page,
        baselineKey: {
          browserKind: 'chromium',
          browserBuild: handle.browserBuild,
          viewportWidth: mobile.viewportWidth,
          viewportHeight: mobile.viewportHeight,
          deviceScaleFactor: mobile.deviceScaleFactor,
          fontSetDigest: FONT_DIGEST,
          commitSha: 'e3c3934',
        },
        retentionPolicy: RETENTION,
        actions: async (page) => {
          const dpr = await page.evaluate<number>('window.devicePixelRatio');
          const touchPoints = await page.evaluate<number>('navigator.maxTouchPoints');
          const ax = await page.getDomAccessibilitySnapshot();
          expect(dpr).toBeCloseTo(mobile.deviceScaleFactor, 2);
          expect(touchPoints).toBeGreaterThan(0);
          expect(ax.some((n) => n.testId === 'go')).toBe(true);
          await page.setScrollPosition(0, 320);
          expect((await page.getScrollPosition()).scrollY).toBe(320);
          const rotated = await page.applyDevice(rotateDeviceDescriptor(mobile));
          expect(rotated.recreated).toBe(false);
          return true;
        },
      });

      expect(handle.getContextCreateCount()).toBe(2);
      expect(outcome.result.passed).toBe(true);
      expect(outcome.result.certificationKind).toBe('independent_chromium_fidelity');
      expect(outcome.certificationDisclaimer).toContain('not_webview2_or_real_device');
      expect(mem.get(outcome.result.afterImageDigest)?.length).toBeGreaterThan(100);
    } finally {
      await handle.close();
      void server.stop(true);
    }
  }, 30_000);
});
