import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ConsoleFinding,
  DeviceDescriptor,
  DomAccessibilityNode,
  NetworkFinding,
  PreviewTargetInfo,
} from '@usagii/shared';
import {
  loadPlaywrightCoreModule,
  type PlaywrightBrowserLike,
  type PlaywrightContextLike,
  type PlaywrightPageLike,
} from '../browser/playwright-driver';
import type { PreviewAutomationPage } from './cdp-session-adapter';
import { requiresContextRecreation } from './device-presets';
import {
  isAllowedPreviewOrigin,
  PreviewRegistryError,
  type PreviewTargetRegistry,
} from './target-registry';

export interface ChromiumSessionHandle {
  readonly target: PreviewTargetInfo;
  readonly browserBuild: string;
  readonly profileDir: string;
  readonly page: PreviewAutomationPage;
  getContextCreateCount(): number;
  close(): Promise<void>;
}

export interface LaunchChromiumOptions {
  readonly targetId: string;
  readonly label: string;
  readonly initialUrl: string;
  readonly initialDevice: DeviceDescriptor;
  readonly registry: PreviewTargetRegistry;
  readonly ownerId: string;
  readonly headless?: boolean;
  readonly tempRootDir?: string;
  readonly playwrightEntryPath?: string;
  readonly toolManager?: { resolveEntryPath(toolId: string): Promise<string | null> };
}

async function resolvePlaywrightEntry(options: LaunchChromiumOptions): Promise<string> {
  if (options.playwrightEntryPath) {
    return options.playwrightEntryPath;
  }
  if (options.toolManager) {
    const resolved = await options.toolManager.resolveEntryPath('playwright-core');
    if (resolved) return resolved;
  }
  try {
    const req = createRequire(import.meta.url);
    return req.resolve('playwright-core');
  } catch {
    throw new PreviewRegistryError(
      'automation_blocked',
      'playwright-core is not installed or is excluded from the compiled sidecar; install via ToolManager or pass playwrightEntryPath',
    );
  }
}

function readPngDimensions(
  bytes: Uint8Array,
  fallbackW: number,
  fallbackH: number,
): {
  width: number;
  height: number;
} {
  // PNG IHDR starts at byte offset 16 (4-byte big-endian width, 4-byte big-endian height).
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      width: view.getUint32(16, false),
      height: view.getUint32(20, false),
    };
  }
  return { width: fallbackW, height: fallbackH };
}

const DOM_SNAPSHOT_EXPRESSION = `(() => {
  const out = [];
  const elements = document.querySelectorAll('a,button,input,select,textarea,h1,h2,main,[data-testid],[role]');
  let idx = 0;
  for (const el of elements) {
    if (out.length >= 64) break;
    const rect = el.getBoundingClientRect();
    const testId = el.getAttribute('data-testid') || undefined;
    const domId = el.id || undefined;
    const ariaLabel = el.getAttribute('aria-label') || undefined;
    const text = (el.textContent || '').trim().slice(0, 120) || undefined;
    out.push({
      nodeId: domId || 'node-' + (++idx),
      role: el.getAttribute('role') || el.tagName.toLowerCase(),
      name: ariaLabel || text || el.tagName.toLowerCase(),
      tagName: el.tagName.toLowerCase(),
      boundsCss: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      ...(testId ? { testId } : {}),
      ...(domId ? { domId } : {}),
      ...(ariaLabel ? { ariaLabel } : {}),
      ...(text ? { textExcerpt: text } : {}),
    });
  }
  return out;
})()`;

const SCROLL_POSITION_EXPRESSION = '({ scrollX: window.scrollX, scrollY: window.scrollY })';

/**
 * Launches a separately pinned Chromium instance with a fresh disposable profile directory.
 * Always labeled `independent_chromium_fidelity` (never WebView2 or real-device certification).
 */
export async function launchPinnedChromiumTarget(
  options: LaunchChromiumOptions,
): Promise<ChromiumSessionHandle> {
  if (!isAllowedPreviewOrigin(options.initialUrl)) {
    throw new PreviewRegistryError(
      'forbidden_target',
      `refusing trusted-shell or invalid target URL: ${options.initialUrl}`,
    );
  }
  const { chromium } = await loadPlaywrightCoreModule(await resolvePlaywrightEntry(options));
  const executablePath = chromium.executablePath();
  if (!existsSync(executablePath)) {
    throw new Error(`pinned chromium executable missing: ${executablePath}`);
  }
  const profileDir = mkdtempSync(join(options.tempRootDir ?? tmpdir(), 'usagii-m5-chromium-'));
  let browser: PlaywrightBrowserLike | undefined;
  let context: PlaywrightContextLike | undefined;
  let pwPage: PlaywrightPageLike | undefined;
  let contextCreateCount = 0;
  let activeDevice = options.initialDevice;
  const consoleFindings: ConsoleFinding[] = [];
  const networkFindings: NetworkFinding[] = [];
  let registered = false;
  let attached = false;

  const wirePageListeners = (page: PlaywrightPageLike): void => {
    page.on('console', (rawMsg) => {
      const msg = rawMsg as { type(): string; text(): string };
      const kind = msg.type();
      const level =
        kind === 'warning' ? 'warn' : kind === 'error' || kind === 'info' ? kind : 'log';
      consoleFindings.push({ level, text: msg.text(), timestampMs: Date.now() });
    });
    page.on('response', (rawRes) => {
      const res = rawRes as {
        url(): string;
        status(): number;
        request(): { method(): string };
      };
      networkFindings.push({
        url: res.url(),
        method: res.request().method(),
        status: res.status(),
        failed: res.status() >= 400,
        durationMs: 0,
      });
    });
  };

  const openContext = async (device: DeviceDescriptor): Promise<void> => {
    if (!browser) {
      throw new Error('browser not launched');
    }
    if (context) {
      await context.close();
    }
    contextCreateCount += 1;
    context = await browser.newContext({
      viewport: { width: device.viewportWidth, height: device.viewportHeight },
      deviceScaleFactor: device.deviceScaleFactor,
      userAgent: device.userAgent,
      hasTouch: device.hasTouch,
      isMobile: device.isMobile,
    });
    pwPage = await context.newPage();
    wirePageListeners(pwPage);
    activeDevice = device;
  };

  try {
    browser = await chromium.launch({
      executablePath,
      headless: options.headless ?? true,
      downloadsPath: profileDir,
      args: ['--no-first-run', '--no-default-browser-check'],
    });
    const browserBuild = browser.version();
    await openContext(options.initialDevice);

    const target = options.registry.registerIndependentChromium({
      targetId: options.targetId,
      label: options.label,
      url: options.initialUrl,
      profileDir,
      disposableProfile: true,
      browserBuild,
      isWebView2Certification: false,
      isRealDeviceCertification: false,
    });
    registered = true;
    options.registry.attachExclusive(options.targetId, options.ownerId);
    attached = true;

    let closed = false;
    const closeAll = async (): Promise<void> => {
      if (closed) return;
      closed = true;
      try {
        await context?.close();
        await browser?.close();
      } finally {
        if (attached) {
          try {
            options.registry.detach(options.targetId, options.ownerId);
          } catch {
            // Already detached.
          }
          attached = false;
        }
        if (registered) {
          options.registry.unregister(options.targetId);
          registered = false;
        }
        rmSync(profileDir, { recursive: true, force: true });
      }
    };

    const page: PreviewAutomationPage = {
      async navigate(url: string): Promise<{ frameId: string }> {
        if (!isAllowedPreviewOrigin(url)) {
          throw new PreviewRegistryError('forbidden_target', `forbidden preview URL: ${url}`);
        }
        if (!pwPage) {
          throw new Error('chromium page unavailable');
        }
        await pwPage.goto(url, { waitUntil: 'load' });
        return { frameId: 'main' };
      },
      async applyDevice(device: DeviceDescriptor): Promise<{ recreated: boolean }> {
        if (requiresContextRecreation(activeDevice, device)) {
          const currentUrl = pwPage?.url();
          await openContext(device);
          if (currentUrl && currentUrl !== 'about:blank' && isAllowedPreviewOrigin(currentUrl)) {
            await pwPage?.goto(currentUrl, { waitUntil: 'load' });
          }
          return { recreated: true };
        }
        await pwPage?.setViewportSize({
          width: device.viewportWidth,
          height: device.viewportHeight,
        });
        activeDevice = device;
        return { recreated: false };
      },
      async captureScreenshot(): Promise<{ bytes: Uint8Array; width: number; height: number }> {
        if (!pwPage) {
          throw new Error('chromium page unavailable');
        }
        const buf = await pwPage.screenshot({ type: 'png' });
        const bytes = new Uint8Array(buf);
        const dims = readPngDimensions(
          bytes,
          Math.round(activeDevice.viewportWidth * activeDevice.deviceScaleFactor),
          Math.round(activeDevice.viewportHeight * activeDevice.deviceScaleFactor),
        );
        return { bytes, width: dims.width, height: dims.height };
      },
      async evaluate<T>(expression: string): Promise<T> {
        if (!pwPage) {
          throw new Error('chromium page unavailable');
        }
        return (await pwPage.evaluate(expression)) as T;
      },
      async getDomAccessibilitySnapshot(): Promise<readonly DomAccessibilityNode[]> {
        if (!pwPage) {
          return [];
        }
        return await pwPage.evaluate<readonly DomAccessibilityNode[]>(DOM_SNAPSHOT_EXPRESSION);
      },
      async getScrollPosition(): Promise<{ scrollX: number; scrollY: number }> {
        if (!pwPage) return { scrollX: 0, scrollY: 0 };
        return await pwPage.evaluate<{ scrollX: number; scrollY: number }>(
          SCROLL_POSITION_EXPRESSION,
        );
      },
      async setScrollPosition(x: number, y: number): Promise<void> {
        await pwPage?.evaluate(`window.scrollTo(${Math.round(x)}, ${Math.round(y)})`);
      },
      drainFindings() {
        return {
          console: consoleFindings.splice(0),
          network: networkFindings.splice(0),
        };
      },
      close: closeAll,
    };

    return {
      target,
      browserBuild,
      profileDir,
      page,
      getContextCreateCount: () => contextCreateCount,
      close: closeAll,
    };
  } catch (err) {
    try {
      await context?.close();
      await browser?.close();
    } finally {
      if (attached) {
        try {
          options.registry.detach(options.targetId, options.ownerId);
        } catch {
          // Ignore cleanup errors.
        }
      }
      if (registered) {
        options.registry.unregister(options.targetId);
      }
      rmSync(profileDir, { recursive: true, force: true });
    }
    throw err;
  }
}
