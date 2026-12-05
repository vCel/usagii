import type {
  ConsoleFinding,
  DeviceDescriptor,
  DomAccessibilityNode,
  NetworkFinding,
} from '@usagii/shared';
import type { BrokerClient } from './broker-client';
import { isAllowedPreviewOrigin, PreviewRegistryError } from './target-registry';

export interface PreviewAutomationPage {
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

/** Adapts an authenticated `BrokerClient` onto WebView2 CDP calls for isolated preview runs. */
export function createBrokerCdpPage(client: BrokerClient): PreviewAutomationPage {
  const consoleFindings: ConsoleFinding[] = [];
  const networkFindings: NetworkFinding[] = [];
  let activeDevice: DeviceDescriptor | null = null;

  const unsubscribe = client.onEvent((event) => {
    if (event.method === 'Runtime.consoleAPICalled') {
      const levelRaw = String(event.params.type ?? 'log');
      const level =
        levelRaw === 'warning'
          ? 'warn'
          : levelRaw === 'error' || levelRaw === 'info'
            ? levelRaw
            : 'log';
      consoleFindings.push({
        level,
        text: JSON.stringify(event.params.args ?? []),
        timestampMs: Date.now(),
      });
    } else if (event.method === 'Network.responseReceived') {
      const response = (event.params.response ?? {}) as { url?: string; status?: number };
      networkFindings.push({
        url: String(response.url ?? ''),
        method: 'GET',
        status: Number(response.status ?? 0),
        failed: Number(response.status ?? 0) >= 400,
        durationMs: 0,
      });
    }
  });

  return {
    async navigate(url: string): Promise<{ frameId: string }> {
      if (!isAllowedPreviewOrigin(url)) {
        throw new PreviewRegistryError('forbidden_target', `forbidden preview URL: ${url}`);
      }
      const res = await client.callCdp<{ frameId?: string }>('Page.navigate', { url });
      return { frameId: res.frameId ?? 'main' };
    },
    async applyDevice(device: DeviceDescriptor): Promise<{ recreated: boolean }> {
      const recreated =
        activeDevice === null ||
        activeDevice.deviceScaleFactor !== device.deviceScaleFactor ||
        activeDevice.hasTouch !== device.hasTouch ||
        activeDevice.isMobile !== device.isMobile ||
        activeDevice.userAgent !== device.userAgent;
      await client.callCdp('Emulation.setDeviceMetricsOverride', {
        width: device.viewportWidth,
        height: device.viewportHeight,
        deviceScaleFactor: device.deviceScaleFactor,
        mobile: device.isMobile,
      });
      await client.callCdp('Emulation.setUserAgentOverride', { userAgent: device.userAgent });
      await client.callCdp('Emulation.setTouchEmulationEnabled', { enabled: device.hasTouch });
      activeDevice = device;
      return { recreated };
    },
    async captureScreenshot(): Promise<{ bytes: Uint8Array; width: number; height: number }> {
      const res = await client.callCdp<{ data?: string }>('Page.captureScreenshot', {
        format: 'png',
      });
      const bytes = res.data ? Uint8Array.from(Buffer.from(res.data, 'base64')) : new Uint8Array(0);
      const scale = activeDevice?.deviceScaleFactor ?? 1;
      return {
        bytes,
        width: Math.round((activeDevice?.viewportWidth ?? 1280) * scale),
        height: Math.round((activeDevice?.viewportHeight ?? 800) * scale),
      };
    },
    async evaluate<T>(expression: string): Promise<T> {
      const res = await client.callCdp<{ result?: { value?: T } }>('Runtime.evaluate', {
        expression,
        returnByValue: true,
      });
      return res.result?.value as T;
    },
    async getDomAccessibilitySnapshot(): Promise<readonly DomAccessibilityNode[]> {
      const res = await client.callCdp<{ nodes?: readonly DomAccessibilityNode[] }>(
        'Accessibility.getFullAXTree',
        {},
      );
      return res.nodes ?? [];
    },
    async getScrollPosition(): Promise<{ scrollX: number; scrollY: number }> {
      const res = await client.callCdp<{
        visualViewport?: { pageX?: number; pageY?: number };
      }>('Page.getLayoutMetrics', {});
      return {
        scrollX: res.visualViewport?.pageX ?? 0,
        scrollY: res.visualViewport?.pageY ?? 0,
      };
    },
    async setScrollPosition(x: number, y: number): Promise<void> {
      await client.callCdp('Runtime.evaluate', {
        expression: `window.scrollTo(${Number(x)}, ${Number(y)})`,
      });
    },
    drainFindings() {
      const out = {
        console: consoleFindings.splice(0),
        network: networkFindings.splice(0),
      };
      return out;
    },
    async close(): Promise<void> {
      unsubscribe();
      await client.detach();
    },
  };
}
