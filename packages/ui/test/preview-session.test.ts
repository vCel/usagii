import { describe, expect, test } from 'bun:test';
import type {
  AnnotationSendPreview,
  AnnotationShape,
  CssSpaceRect,
  DeviceDescriptor,
  FrozenFrameMetadata,
  NormalizedRect,
} from '@usagii/shared';

const IPC_MODULE = '../src/lib/preview-ipc';
const SESSION_MODULE = '../src/lib/preview-session';

interface FakeBrokerStatus {
  readonly targetId: string;
  readonly kind: 'isolated_webview2' | 'pinned_chromium_independent';
  readonly url: string;
  readonly isolationVerdict: 'proven' | 'blocked';
  readonly certificationKind: 'isolated_webview2_brokered' | 'independent_chromium_fidelity';
  readonly isWebView2Certification: boolean;
  readonly isRealDeviceCertification: boolean;
  readonly attachedBy: string | null;
  readonly navigationGeneration: number;
  readonly blockedReasonCode?: string;
}

function makeHash(fill: string): string {
  return fill.repeat(64);
}

function makeFakeIpc(initialStatus?: Partial<FakeBrokerStatus>) {
  let status: FakeBrokerStatus = {
    targetId: 'preview-1',
    kind: 'isolated_webview2',
    url: 'http://127.0.0.1:4173/',
    isolationVerdict: 'proven',
    certificationKind: 'isolated_webview2_brokered',
    isWebView2Certification: false,
    isRealDeviceCertification: false,
    attachedBy: null,
    navigationGeneration: 1,
    ...initialStatus,
  };
  const visibilityCalls: boolean[] = [];
  const sentPayloads: Array<{ preview: AnnotationSendPreview }> = [];
  const openCalls: string[] = [];
  const navigateCalls: string[] = [];
  let focusCalls = 0;

  return {
    visibilityCalls,
    sentPayloads,
    openCalls,
    navigateCalls,
    getFocusCalls: () => focusCalls,
    bumpGeneration(nextUrl = 'http://127.0.0.1:4173/next'): void {
      status = {
        ...status,
        url: nextUrl,
        navigationGeneration: status.navigationGeneration + 1,
      };
    },
    port: {
      async getStatus(): Promise<FakeBrokerStatus> {
        return status;
      },
      async openPreview(url: string): Promise<FakeBrokerStatus> {
        openCalls.push(url);
        status = { ...status, url, attachedBy: 'preview-ui' };
        return status;
      },
      async navigate(url: string): Promise<FakeBrokerStatus> {
        navigateCalls.push(url);
        status = {
          ...status,
          url,
          navigationGeneration: status.navigationGeneration + 1,
        };
        return status;
      },
      async setVisibility(visible: boolean): Promise<void> {
        visibilityCalls.push(visible);
      },
      async focusPreview(): Promise<void> {
        focusCalls += 1;
      },
      async captureFrozenFrame(): Promise<FrozenFrameMetadata> {
        return {
          targetId: status.targetId,
          frameId: `frame-${status.navigationGeneration}`,
          navigationGeneration: status.navigationGeneration,
          pageUrl: status.url,
          viewportWidthCss: 1280,
          viewportHeightCss: 720,
          imageWidthPx: 2560,
          imageHeightPx: 1440,
          scrollX: 100,
          scrollY: 200,
          zoom: 1,
          deviceScaleFactor: 2,
          hostDpiScale: 1.5,
          screenshotHash: makeHash('a'),
          capturedAt: 1_795_000_000_000,
        };
      },
      async sendAnnotation(payload: {
        preview: AnnotationSendPreview;
        shapes: readonly AnnotationShape[];
        cssMapping: readonly CssSpaceRect[];
      }): Promise<{ annotationId: string }> {
        sentPayloads.push({ preview: payload.preview });
        return { annotationId: `ann-${sentPayloads.length}` };
      },
    },
  };
}

describe('S5.18 preview IPC port and reactive preview session (RED until S5.21)', () => {
  test('createTauriPreviewIpc invokes Tauri commands and wraps errors by code only', async () => {
    const { createTauriPreviewIpc, PreviewIpcError } = (await import(IPC_MODULE)) as {
      PreviewIpcError: new (code: string, message?: string) => Error & { code: string };
      createTauriPreviewIpc: (
        invokeFn?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>,
      ) => {
        getStatus(): Promise<FakeBrokerStatus>;
        openPreview(url: string): Promise<FakeBrokerStatus>;
        navigate(url: string): Promise<FakeBrokerStatus>;
        setVisibility(visible: boolean): Promise<void>;
        focusPreview(): Promise<void>;
      };
    };

    const calls: Array<{ cmd: string; args: Record<string, unknown> | undefined }> = [];
    const ipc = createTauriPreviewIpc(async <T>(cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (cmd === 'preview_navigate' && args?.url === 'fail://forbidden') {
        throw { code: 'forbidden_target', message: 'secret detail C:\\Users\\demo' };
      }
      if (cmd === 'preview_navigate' && args?.url === 'fail://string-blocked') {
        throw 'automation_blocked';
      }
      if (cmd === 'preview_focus') {
        throw new Error('raw failure');
      }
      return {
        targetId: 'preview-1',
        kind: 'isolated_webview2',
        url: 'http://127.0.0.1:4173/',
        isolationVerdict: 'proven',
        certificationKind: 'isolated_webview2_brokered',
        isWebView2Certification: false,
        isRealDeviceCertification: false,
        attachedBy: null,
        navigationGeneration: 1,
      } as unknown as T;
    });

    await ipc.getStatus();
    await ipc.openPreview('http://127.0.0.1:4173/');
    await ipc.setVisibility(false);
    expect(calls.map((c) => c.cmd)).toEqual([
      'preview_broker_status',
      'preview_open',
      'preview_set_visibility',
    ]);

    let forbiddenErr: (Error & { code?: string }) | undefined;
    try {
      await ipc.navigate('fail://forbidden');
    } catch (err) {
      forbiddenErr = err as Error & { code?: string };
    }
    expect(forbiddenErr).toBeInstanceOf(PreviewIpcError);
    expect(forbiddenErr?.code).toBe('forbidden_target');

    let blockedStringErr: (Error & { code?: string }) | undefined;
    try {
      await ipc.navigate('fail://string-blocked');
    } catch (err) {
      blockedStringErr = err as Error & { code?: string };
    }
    expect(blockedStringErr).toBeInstanceOf(PreviewIpcError);
    expect(blockedStringErr?.code).toBe('isolation_blocked');

    let genericErr: (Error & { code?: string }) | undefined;
    try {
      await ipc.focusPreview();
    } catch (err) {
      genericErr = err as Error & { code?: string };
    }
    expect(genericErr?.code).toBe('operation_failed');
    expect(calls[calls.length - 1]?.args).toEqual({ target: 'preview' });
  });

  test('enforces blocked verdict, independent Chromium label, device rotation and mixed-DPI metrics', async () => {
    const { createPreviewSession, rotatePreviewDevice, computeMixedDpiNotice, UI_DEVICE_PRESETS } =
      (await import(SESSION_MODULE)) as {
        UI_DEVICE_PRESETS: readonly DeviceDescriptor[];
        rotatePreviewDevice: (d: DeviceDescriptor) => DeviceDescriptor;
        computeMixedDpiNotice: (
          d: DeviceDescriptor,
          hostScale: number,
        ) => {
          mixed: boolean;
          hostDpiScale: number;
          emulatedScale: number;
          backingWidthPx: number;
          backingHeightPx: number;
        };
        createPreviewSession: (opts: Record<string, unknown>) => {
          status(): FakeBrokerStatus;
          device(): DeviceDescriptor;
          mixedDpi(): { mixed: boolean };
          errorCode(): string | null;
          loadStatus(): Promise<void>;
          selectDevice(id: string): void;
          rotateDevice(): void;
          freezeFrame(): Promise<boolean>;
        };
      };

    expect(UI_DEVICE_PRESETS.length).toBeGreaterThanOrEqual(4);
    const fakeBlocked = makeFakeIpc({
      kind: 'pinned_chromium_independent',
      isolationVerdict: 'blocked',
      certificationKind: 'independent_chromium_fidelity',
      isWebView2Certification: false,
      isRealDeviceCertification: false,
      blockedReasonCode: 'isolation_blocked',
    });
    const blockedSession = createPreviewSession({ ipc: fakeBlocked.port, hostDpiScale: 1.5 });
    await blockedSession.loadStatus();
    expect(blockedSession.status().isWebView2Certification).toBe(false);
    expect(blockedSession.status().isRealDeviceCertification).toBe(false);
    expect(blockedSession.errorCode()).toBe('isolation_blocked');
    expect(await blockedSession.freezeFrame()).toBe(false);

    const mobile = UI_DEVICE_PRESETS.find((d) => d.presetId === 'mobile-iphone-emulated');
    expect(mobile).toBeDefined();
    if (mobile) {
      const rotated = rotatePreviewDevice(mobile);
      expect(rotated.orientation).toBe('landscape');
      expect(rotated.viewportWidth).toBe(mobile.viewportHeight);
      expect(rotated.viewportHeight).toBe(mobile.viewportWidth);
      const dpi = computeMixedDpiNotice(mobile, 1.25);
      expect(dpi.mixed).toBe(true);
      expect(dpi.backingWidthPx).toBe(Math.round(mobile.viewportWidth * mobile.deviceScaleFactor));
    }

    const fakeProven = makeFakeIpc({ isolationVerdict: 'proven' });
    const session = createPreviewSession({ ipc: fakeProven.port, hostDpiScale: 1.5 });
    await session.loadStatus();
    session.selectDevice('mobile-iphone-emulated');
    expect(session.device().certificationNotice).toBe('emulated_not_real_device');
    expect(session.mixedDpi().mixed).toBe(true);
    session.rotateDevice();
    expect(session.device().orientation).toBe('landscape');
  });

  test('opens the isolated window on first navigation then navigates subsequently', async () => {
    const { createPreviewSession } = (await import(SESSION_MODULE)) as {
      createPreviewSession: (opts: Record<string, unknown>) => {
        loadStatus(): Promise<void>;
        navigateTo(url?: string): Promise<boolean>;
        errorCode(): string | null;
      };
    };

    const fake = makeFakeIpc();
    const session = createPreviewSession({ ipc: fake.port, hostDpiScale: 1 });
    await session.loadStatus();

    // Backend reports no attached window yet, so the first navigation opens it.
    expect(await session.navigateTo('http://127.0.0.1:4173/open-first')).toBe(true);
    expect(fake.openCalls).toEqual(['http://127.0.0.1:4173/open-first']);
    expect(fake.navigateCalls).toEqual([]);

    // The window now exists; subsequent navigations use preview_navigate only.
    expect(await session.navigateTo('http://127.0.0.1:4173/second')).toBe(true);
    expect(fake.openCalls).toHaveLength(1);
    expect(fake.navigateCalls).toEqual(['http://127.0.0.1:4173/second']);
    expect(session.errorCode()).toBeNull();
  });

  test('supports all 4 annotation tools, keyboard workflow, stale rejection and zero auto-forward', async () => {
    const { createPreviewSession, normalizedRectToCss, shapeToNormalizedRect } = (await import(
      SESSION_MODULE
    )) as {
      normalizedRectToCss: (rect: NormalizedRect, frame: FrozenFrameMetadata) => CssSpaceRect;
      shapeToNormalizedRect: (shape: AnnotationShape) => NormalizedRect;
      createPreviewSession: (opts: Record<string, unknown>) => {
        frozenFrame(): FrozenFrameMetadata | null;
        tool(): string;
        shapes(): readonly AnnotationShape[];
        cursor(): { active: boolean; x: number; y: number; width: number; height: number };
        noteText(): string;
        sendPreview(): AnnotationSendPreview | null;
        sendOpen(): boolean;
        nativeVisible(): boolean;
        errorCode(): string | null;
        sentCount(): number;
        loadStatus(): Promise<void>;
        navigateTo(url: string): Promise<boolean>;
        freezeFrame(): Promise<boolean>;
        unfreezeFrame(): void;
        selectTool(tool: 'box' | 'freehand' | 'arrow' | 'text'): void;
        setNoteText(text: string): void;
        startKeyboardPlacement(): void;
        handleAnnotationKey(key: string, shiftKey?: boolean): boolean;
        addShape(shape: AnnotationShape): void;
        clearShapes(): void;
        openSendPreview(): Promise<AnnotationSendPreview | null>;
        closeSendPreview(): void;
        confirmSend(): Promise<boolean>;
        setCoveredByOverlay(covered: boolean): void;
      };
    };

    const fake = makeFakeIpc();
    const visibilityChanges: boolean[] = [];
    const session = createPreviewSession({
      ipc: fake.port,
      hostDpiScale: 1.5,
      onNativeVisibilityChange: (visible: boolean) => visibilityChanges.push(visible),
    });
    await session.loadStatus();

    // Forbidden trusted-shell navigation must fail closed before IPC!
    expect(await session.navigateTo('http://localhost:1420/app')).toBe(false);
    expect(session.errorCode()).toBe('forbidden_target');
    expect(await session.navigateTo('tauri://localhost/index.html')).toBe(false);
    expect(session.errorCode()).toBe('forbidden_target');

    expect(await session.freezeFrame()).toBe(true);
    const frame = session.frozenFrame();
    expect(frame).not.toBeNull();

    // Keyboard placement + nudge + resize + commit across box tool.
    session.selectTool('box');
    session.startKeyboardPlacement();
    expect(session.cursor().active).toBe(true);
    const startX = session.cursor().x;
    const startW = session.cursor().width;
    expect(session.handleAnnotationKey('ArrowRight', false)).toBe(true);
    expect(session.cursor().x).toBeGreaterThan(startX);
    expect(session.handleAnnotationKey('ArrowRight', true)).toBe(true);
    expect(session.cursor().width).toBeGreaterThan(startW);
    expect(session.handleAnnotationKey('Enter', false)).toBe(true);
    expect(session.shapes()).toHaveLength(1);
    expect(session.cursor().active).toBe(false);

    // Escape cancels active placement without adding another shape.
    session.selectTool('arrow');
    session.startKeyboardPlacement();
    expect(session.handleAnnotationKey('Escape', false)).toBe(true);
    expect(session.shapes()).toHaveLength(1);
    expect(session.cursor().active).toBe(false);

    // Commit keyboard shapes for freehand, arrow and text as well.
    for (const toolName of ['freehand', 'arrow', 'text'] as const) {
      session.selectTool(toolName);
      session.startKeyboardPlacement();
      expect(session.handleAnnotationKey('ArrowDown', false)).toBe(true);
      expect(session.handleAnnotationKey('Enter', false)).toBe(true);
    }
    expect(session.shapes().map((s) => s.tool)).toEqual(['box', 'freehand', 'arrow', 'text']);

    if (frame) {
      const boxRect = shapeToNormalizedRect(session.shapes()[0] as AnnotationShape);
      const css = normalizedRectToCss(boxRect, frame);
      expect(css.x).toBeCloseTo(frame.scrollX + boxRect.x * frame.viewportWidthCss, 4);
      expect(css.y).toBeCloseTo(frame.scrollY + boxRect.y * frame.viewportHeightCss, 4);
    }

    // Never auto-forward before explicit dialog open + confirmSend.
    session.setNoteText('Inspect header alignment with Bearer sk-secret-12345678');
    expect(fake.sentPayloads).toHaveLength(0);

    const preview = await session.openSendPreview();
    expect(preview).not.toBeNull();
    expect(preview?.autoForwardToProvider).toBe(false);
    expect(preview?.redactedText).not.toContain('sk-secret-12345678');
    expect(preview?.redactedText).toContain('[REDACTED]');
    expect(session.sendOpen()).toBe(true);
    expect(session.nativeVisible()).toBe(false);
    expect(fake.visibilityCalls.at(-1)).toBe(false);
    expect(visibilityChanges.at(-1)).toBe(false);
    expect(fake.sentPayloads).toHaveLength(0);

    // Overlay cover keeps native hidden even if dialog closes.
    session.setCoveredByOverlay(true);
    session.closeSendPreview();
    expect(session.nativeVisible()).toBe(false);
    session.setCoveredByOverlay(false);
    expect(session.nativeVisible()).toBe(true);

    // Confirming while current sends exactly once.
    await session.openSendPreview();
    expect(await session.confirmSend()).toBe(true);
    expect(fake.sentPayloads).toHaveLength(1);
    expect(session.sentCount()).toBe(1);

    // Stale navigation rejection on confirm / openSendPreview after target navigates away.
    expect(await session.freezeFrame()).toBe(true);
    session.addShape({
      tool: 'box',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
    });
    fake.bumpGeneration('http://127.0.0.1:4173/changed');
    const staleOpen = await session.openSendPreview();
    expect(staleOpen).toBeNull();
    expect(session.errorCode()).toBe('stale_navigation');
    expect(fake.sentPayloads).toHaveLength(1);

    session.unfreezeFrame();
    expect(session.frozenFrame()).toBeNull();
    session.clearShapes();
    expect(session.shapes()).toHaveLength(0);
  });
});
