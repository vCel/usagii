import { describe, expect, test } from 'bun:test';

interface DeviceDescriptor {
  readonly presetId: string;
  readonly labelKey: string;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly deviceScaleFactor: number;
  readonly userAgent: string;
  readonly orientation: 'portrait' | 'landscape';
  readonly hasTouch: boolean;
  readonly isMobile: boolean;
  readonly certificationNotice?: 'emulated_not_real_device';
}

interface MixedDpiMetrics {
  readonly hostDpiScale: number;
  readonly targetDpr: number;
  readonly pageZoom: number;
  readonly viewportCss: { readonly width: number; readonly height: number };
  readonly backingPixelWidth: number;
  readonly backingPixelHeight: number;
  readonly effectiveScale: number;
  readonly hostToTargetRatio: number;
}

interface EmulationContextPort {
  createContext(device: DeviceDescriptor): Promise<{ contextId: string }>;
  resizeViewport(contextId: string, width: number, height: number): Promise<void>;
  disposeContext(contextId: string): Promise<void>;
}

interface DevicePresetsModule {
  DEVICE_PRESETS: readonly DeviceDescriptor[];
  getDevicePreset(presetId: string): DeviceDescriptor;
  rotateDeviceDescriptor(descriptor: DeviceDescriptor): DeviceDescriptor;
  requiresContextRecreation(previous: DeviceDescriptor | null, next: DeviceDescriptor): boolean;
  computeMixedDpiMetrics(input: {
    hostDpiScale: number;
    targetDpr: number;
    pageZoom: number;
    viewportCss: { width: number; height: number };
  }): MixedDpiMetrics;
  applyDeviceWithContextPort(
    port: EmulationContextPort,
    previous: { descriptor: DeviceDescriptor; contextId: string } | null,
    next: DeviceDescriptor,
  ): Promise<{ recreated: boolean; descriptor: DeviceDescriptor; contextId: string }>;
}

const devicePresetsPath = '../src/preview/device-presets';

async function loadDevicePresets(): Promise<DevicePresetsModule> {
  return (await import(devicePresetsPath)) as DevicePresetsModule;
}

describe('S5.4 Device presets, context recreation and mixed-DPI metrics (RED until S5.8)', () => {
  test('ships desktop, tablet and mobile presets with honest non-device certification notices', async () => {
    const mod = await loadDevicePresets();
    expect(mod.DEVICE_PRESETS.length).toBeGreaterThanOrEqual(6);

    const desktop = mod.getDevicePreset('desktop-1280');
    expect(desktop.viewportWidth).toBe(1280);
    expect(desktop.isMobile).toBe(false);
    expect(desktop.hasTouch).toBe(false);

    for (const id of ['android-pixel-emulated', 'ios-iphone-emulated']) {
      const mobile = mod.getDevicePreset(id);
      expect(mobile.isMobile).toBe(true);
      expect(mobile.hasTouch).toBe(true);
      expect(mobile.deviceScaleFactor).toBeGreaterThanOrEqual(2);
      expect(mobile.certificationNotice).toBe('emulated_not_real_device');
    }
  });

  test('rotation swaps viewport dimensions and orientation while preserving DPR, UA and touch flags', async () => {
    const mod = await loadDevicePresets();
    const portrait = mod.getDevicePreset('android-pixel-emulated');
    const landscape = mod.rotateDeviceDescriptor(portrait);
    expect(landscape.orientation).toBe('landscape');
    expect(landscape.viewportWidth).toBe(portrait.viewportHeight);
    expect(landscape.viewportHeight).toBe(portrait.viewportWidth);
    expect(landscape.deviceScaleFactor).toBe(portrait.deviceScaleFactor);
    expect(landscape.userAgent).toBe(portrait.userAgent);
    expect(landscape.hasTouch).toBe(portrait.hasTouch);
    expect(landscape.isMobile).toBe(portrait.isMobile);
  });

  test('recreates context when mobile/touch/UA/DPR change, reuses context on orientation/viewport resize', async () => {
    const mod = await loadDevicePresets();
    const desktop = mod.getDevicePreset('desktop-1280');
    const desktopHidpi = mod.getDevicePreset('desktop-1440-hidpi');
    const mobile = mod.getDevicePreset('android-pixel-emulated');
    const mobileLandscape = mod.rotateDeviceDescriptor(mobile);

    expect(mod.requiresContextRecreation(null, desktop)).toBe(true);
    expect(mod.requiresContextRecreation(desktop, { ...desktop, viewportWidth: 1024 })).toBe(false);
    expect(mod.requiresContextRecreation(mobile, mobileLandscape)).toBe(false);
    expect(mod.requiresContextRecreation(desktop, desktopHidpi)).toBe(true);
    expect(mod.requiresContextRecreation(desktop, mobile)).toBe(true);

    const log: string[] = [];
    let seq = 0;
    const port: EmulationContextPort = {
      async createContext(d) {
        const contextId = `ctx-${++seq}`;
        log.push(`create:${contextId}:${d.presetId}`);
        return { contextId };
      },
      async resizeViewport(id, w, h) {
        log.push(`resize:${id}:${w}x${h}`);
      },
      async disposeContext(id) {
        log.push(`dispose:${id}`);
      },
    };

    const first = await mod.applyDeviceWithContextPort(port, null, mobile);
    expect(first.recreated).toBe(true);

    const rotated = await mod.applyDeviceWithContextPort(port, first, mobileLandscape);
    expect(rotated.recreated).toBe(false);
    expect(rotated.contextId).toBe(first.contextId);

    const switched = await mod.applyDeviceWithContextPort(port, rotated, desktop);
    expect(switched.recreated).toBe(true);
    expect(switched.contextId).not.toBe(first.contextId);
    expect(log).toEqual([
      'create:ctx-1:android-pixel-emulated',
      `resize:ctx-1:${mobileLandscape.viewportWidth}x${mobileLandscape.viewportHeight}`,
      'dispose:ctx-1',
      'create:ctx-2:desktop-1280',
    ]);
  });

  test('computes mixed-DPI backing dimensions, effective scale and host ratio deterministically', async () => {
    const mod = await loadDevicePresets();
    const metrics = mod.computeMixedDpiMetrics({
      hostDpiScale: 1.5,
      targetDpr: 2,
      pageZoom: 1.25,
      viewportCss: { width: 800, height: 600 },
    });
    expect(metrics.effectiveScale).toBeCloseTo(2.5, 6);
    expect(metrics.backingPixelWidth).toBe(2000);
    expect(metrics.backingPixelHeight).toBe(1500);
    expect(metrics.hostToTargetRatio).toBeCloseTo(2 / 1.5, 6);
  });
});
