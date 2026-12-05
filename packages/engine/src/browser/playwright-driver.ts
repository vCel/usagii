import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type BrowserAutomationDriverKind,
  type BrowserRouteMockSpec,
  type BrowserTestSuiteRequest,
  type BrowserTestSuiteResult,
  browserRouteMockSpecSchema,
  browserTestSuiteRequestSchema,
  browserTestSuiteResultSchema,
} from '@usagii/shared';
import {
  isAllowedPreviewOrigin,
  PreviewRegistryError,
  type PreviewTargetRegistry,
} from '../preview/target-registry';
import { assertIsolatedPreviewCdpPort } from './cdp-client';
import type { BrowserAutomationDriver, DriverConnectOptions } from './driver';

/** Minimal structural types matching `playwright-core` at runtime with zero static bundle dependency. */
export interface PlaywrightRouteLike {
  fulfill(options: {
    status?: number;
    contentType?: string;
    body?: string;
    headers?: Record<string, string>;
  }): Promise<void>;
}

export interface PlaywrightPageLike {
  url(): string;
  goto(
    url: string,
    options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' },
  ): Promise<unknown>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  screenshot(options?: { type?: 'png' | 'jpeg' }): Promise<Uint8Array>;
  evaluate<T>(pageFunction: string): Promise<T>;
  route(url: string, handler: (route: PlaywrightRouteLike) => Promise<void> | void): Promise<void>;
  unroute(
    url: string,
    handler?: (route: PlaywrightRouteLike) => Promise<void> | void,
  ): Promise<void>;
  on(event: string, listener: (...args: unknown[]) => void): void;
}

export interface PlaywrightContextLike {
  pages(): PlaywrightPageLike[];
  newPage(): Promise<PlaywrightPageLike>;
  close(): Promise<void>;
}

export interface PlaywrightBrowserLike {
  contexts(): PlaywrightContextLike[];
  newContext(options?: Record<string, unknown>): Promise<PlaywrightContextLike>;
  version(): string;
  close(): Promise<void>;
}

export interface PlaywrightCoreModuleLike {
  readonly chromium: {
    executablePath(): string;
    launch(options?: Record<string, unknown>): Promise<PlaywrightBrowserLike>;
    connectOverCDP(endpointURL: string): Promise<PlaywrightBrowserLike>;
  };
}

export type PlaywrightDynamicImporter = (specifier: string) => Promise<unknown>;

export interface PlaywrightCdpDriverOptions {
  readonly resolveEntryPath: () => Promise<string | null>;
  readonly allowedRootDir?: string;
  readonly importer?: PlaywrightDynamicImporter;
  readonly runSuite?: (input: {
    request: BrowserTestSuiteRequest;
    cdpPort: number;
    page: PlaywrightPageLike;
    playwright: PlaywrightCoreModuleLike;
  }) => Promise<Omit<BrowserTestSuiteResult, 'driver'>>;
}

function runtimeImport(specifier: string): Promise<unknown> {
  // Dynamic runtime specifier keeps `playwright-core` strictly outside `bun build --compile` bundles.
  return import(specifier);
}

/** Verifies `candidatePath` resides inside `rootDir` after symlink resolution. */
export function isPathContainedWithin(rootDir: string, candidatePath: string): boolean {
  try {
    const realRoot = realpathSync(resolve(rootDir));
    const realTarget = realpathSync(resolve(candidatePath));
    const normRoot = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
    const normTarget = process.platform === 'win32' ? realTarget.toLowerCase() : realTarget;
    const prefix =
      normRoot.endsWith('\\') || normRoot.endsWith('/')
        ? normRoot
        : `${normRoot}${process.platform === 'win32' ? '\\' : '/'}`;
    return normTarget === normRoot || normTarget.startsWith(prefix);
  } catch {
    return false;
  }
}

/** Dynamically loads an installed `playwright-core` entry module from disk at runtime. */
export async function loadPlaywrightCoreModule(
  entryPath: string,
  importer: PlaywrightDynamicImporter = runtimeImport,
  options?: { allowedRootDir?: string },
): Promise<PlaywrightCoreModuleLike> {
  if (options?.allowedRootDir && !isPathContainedWithin(options.allowedRootDir, entryPath)) {
    throw new PreviewRegistryError(
      'forbidden_target',
      `refusing uncontained dynamic module outside ${options.allowedRootDir}: ${entryPath}`,
    );
  }
  const specifier =
    entryPath.startsWith('file://') || !/[\\/]/.test(entryPath)
      ? entryPath
      : pathToFileURL(entryPath).href;
  const loaded = (await importer(specifier)) as Partial<PlaywrightCoreModuleLike> & {
    default?: Partial<PlaywrightCoreModuleLike>;
  };
  const chromium = loaded?.chromium ?? loaded?.default?.chromium;
  if (!chromium || typeof chromium.connectOverCDP !== 'function') {
    throw new Error(`Invalid playwright-core module at ${entryPath}`);
  }
  return { chromium };
}

/**
 * @primitive PlaywrightCdpDriver
 * @invariants
 * - Zero static imports from `playwright-core`; dynamically loads the resolved entry module from `%LOCALAPPDATA%\usagii\tools\playwright-core\` only when installed and invoked.
 * - Enforces R10 port/origin isolation (`isAllowedPreviewOrigin` page selection; optional `PreviewTargetRegistry.attachExclusive`) and attaches strictly to `http://127.0.0.1:${cdpPort}` via `chromium.connectOverCDP(...)` (0 MB Chromium binaries downloaded).
 * @consumers Optional `.spec.ts` E2E runner, `page.route` network mocking, `launchPinnedChromiumTarget`
 */
export class PlaywrightCdpDriver implements BrowserAutomationDriver {
  readonly kind: BrowserAutomationDriverKind = 'playwright-core';
  private readonly resolveEntryPath: PlaywrightCdpDriverOptions['resolveEntryPath'];
  private readonly allowedRootDir?: string;
  private readonly importer: PlaywrightDynamicImporter;
  private readonly runSuite?: PlaywrightCdpDriverOptions['runSuite'];
  private playwright: PlaywrightCoreModuleLike | null = null;
  private browser: PlaywrightBrowserLike | null = null;
  private page: PlaywrightPageLike | null = null;
  private cdpPort: number | null = null;
  private readonly routeCleanups: Array<() => Promise<void>> = [];
  private attachedRegistry: {
    registry: PreviewTargetRegistry;
    targetId: string;
    ownerId: string;
  } | null = null;

  constructor(options: PlaywrightCdpDriverOptions) {
    this.resolveEntryPath = options.resolveEntryPath;
    this.allowedRootDir = options.allowedRootDir;
    this.importer = options.importer ?? runtimeImport;
    this.runSuite = options.runSuite;
  }

  async connect(cdpPort: number, options?: DriverConnectOptions): Promise<void> {
    assertIsolatedPreviewCdpPort(cdpPort);
    if (this.browser || this.attachedRegistry) {
      await this.dispose();
    }
    if (options?.registry && options.targetId) {
      const target = options.registry.getTarget(options.targetId);
      if (target?.isolationVerdict !== 'proven') {
        throw new PreviewRegistryError(
          'automation_blocked',
          'preview target isolation is blocked or unknown',
        );
      }
      if (!isAllowedPreviewOrigin(target.url)) {
        throw new PreviewRegistryError(
          'forbidden_target',
          `refusing trusted-shell target: ${target.url}`,
        );
      }
      const ownerId = options.ownerId ?? 'playwright-cdp-driver';
      options.registry.attachExclusive(options.targetId, ownerId);
      this.attachedRegistry = { registry: options.registry, targetId: options.targetId, ownerId };
    }

    let browser: PlaywrightBrowserLike | null = null;
    try {
      const entryPath = await this.resolveEntryPath();
      if (!entryPath) {
        throw new Error('playwright-core is not installed; install via ToolManager first');
      }
      const mod = await loadPlaywrightCoreModule(entryPath, this.importer, {
        allowedRootDir: this.allowedRootDir,
      });
      browser = await mod.chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
      const allPages = browser.contexts().flatMap((ctx) => ctx.pages());
      const isolatedPage = allPages.find((p) => {
        const url = p.url();
        return url === 'about:blank' || isAllowedPreviewOrigin(url);
      });
      if (!isolatedPage) {
        throw new PreviewRegistryError(
          'forbidden_target',
          `no isolated preview page found over CDP on port ${cdpPort}`,
        );
      }
      this.playwright = mod;
      this.browser = browser;
      this.page = isolatedPage;
      this.cdpPort = cdpPort;
    } catch (err) {
      if (browser) {
        await browser.close().catch(() => undefined);
      }
      this.detachRegistryAttachment();
      throw err;
    }
  }

  async mockRoute(spec: BrowserRouteMockSpec): Promise<() => Promise<void>> {
    const parsed = browserRouteMockSpecSchema.parse(spec);
    if (!this.page) {
      throw new Error('PlaywrightCdpDriver is not connected');
    }
    const page = this.page;
    const handler = async (route: PlaywrightRouteLike): Promise<void> => {
      await route.fulfill({
        status: parsed.status,
        contentType: parsed.contentType,
        body: parsed.body,
        headers: parsed.headers,
      });
    };
    await page.route(parsed.urlPattern, handler);
    let cleaned = false;
    const cleanup = async (): Promise<void> => {
      if (cleaned) return;
      cleaned = true;
      await page.unroute(parsed.urlPattern, handler).catch(() => undefined);
    };
    this.routeCleanups.push(cleanup);
    return cleanup;
  }

  async runTestSuite(request: BrowserTestSuiteRequest): Promise<BrowserTestSuiteResult> {
    const parsed = browserTestSuiteRequestSchema.parse(request);
    if (parsed.targetUrl && !isAllowedPreviewOrigin(parsed.targetUrl)) {
      throw new PreviewRegistryError(
        'forbidden_target',
        `forbidden preview targetUrl: ${parsed.targetUrl}`,
      );
    }
    if (!this.page || !this.playwright || this.cdpPort === null) {
      throw new Error('PlaywrightCdpDriver is not connected');
    }
    if (!this.runSuite) {
      throw new Error(
        'PlaywrightCdpDriver requires a configured test runner (runSuite); refusing to report an unexecuted pass',
      );
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Playwright test suite timed out after ${parsed.timeoutMs}ms`));
      }, parsed.timeoutMs);
    });
    try {
      const outcome = await Promise.race([
        this.runSuite({
          request: parsed,
          cdpPort: this.cdpPort,
          page: this.page,
          playwright: this.playwright,
        }),
        timeoutPromise,
      ]);
      return browserTestSuiteResultSchema.parse({ ...outcome, driver: this.kind });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async dispose(): Promise<void> {
    const cleanups = this.routeCleanups.splice(0);
    for (const cleanup of cleanups) {
      await cleanup();
    }
    try {
      await this.browser?.close();
    } finally {
      this.browser = null;
      this.page = null;
      this.playwright = null;
      this.cdpPort = null;
      this.detachRegistryAttachment();
    }
  }

  private detachRegistryAttachment(): void {
    if (!this.attachedRegistry) return;
    const { registry, targetId, ownerId } = this.attachedRegistry;
    this.attachedRegistry = null;
    try {
      registry.detach(targetId, ownerId);
    } catch {
      // Ignore if already unregistered.
    }
  }
}
