import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { FrozenFrameMetadata, PreviewTabSnapshot } from '@usagii/shared';
import type { Component } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { GlobalGlassTooltip } from '../src/components/primitives/shared';
import { createI18n } from '../src/i18n/catalog';
import type { SupportedLocale } from '../src/i18n/types';
import { createPreviewHistory } from '../src/lib/preview-history';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import {
  registerOverlayBounds,
  setSurfacePending,
} from '../src/primitives/overlay/OverlayBoundsRegistry';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

const SESSION_MODULE = '../src/lib/preview-session';
const PANEL_MODULE = '../src/pages/BrowserPreviewPanel';

afterEach(() => {
  cleanup();
});

function createFakeIpc(overrides?: {
  isolationVerdict?: 'proven' | 'blocked';
  kind?: 'isolated_webview2' | 'pinned_chromium_independent';
  certificationKind?: 'isolated_webview2_brokered' | 'independent_chromium_fidelity';
  blockedReasonCode?: string;
}) {
  const verdict = overrides?.isolationVerdict ?? 'proven';
  const kind = overrides?.kind ?? 'isolated_webview2';
  const certKind =
    overrides?.certificationKind ??
    (kind === 'pinned_chromium_independent'
      ? 'independent_chromium_fidelity'
      : 'isolated_webview2_brokered');

  const visibilityLog: boolean[] = [];
  const focusLog: number[] = [];
  const sentLog: unknown[] = [];
  let generation = 1;
  let currentUrl = 'http://127.0.0.1:4173/';

  const statusSnapshot = () => ({
    targetId: 'preview-1',
    kind,
    url: currentUrl,
    isolationVerdict: verdict,
    certificationKind: certKind,
    isWebView2Certification: false,
    isRealDeviceCertification: false,
    attachedBy: verdict === 'proven' ? 'preview-ui' : null,
    navigationGeneration: generation,
    ...(overrides?.blockedReasonCode ? { blockedReasonCode: overrides.blockedReasonCode } : {}),
  });

  return {
    visibilityLog,
    focusLog,
    sentLog,
    port: {
      async getStatus() {
        return statusSnapshot();
      },
      async openPreview(url: string) {
        currentUrl = url;
        return statusSnapshot();
      },
      async navigate(url: string) {
        currentUrl = url;
        generation += 1;
        return statusSnapshot();
      },
      async setVisibility(visible: boolean) {
        visibilityLog.push(visible);
      },
      async focusPreview() {
        focusLog.push(Date.now());
      },
      async captureFrozenFrame(): Promise<FrozenFrameMetadata> {
        return {
          targetId: 'preview-1',
          frameId: `frame-${generation}`,
          navigationGeneration: generation,
          pageUrl: currentUrl,
          viewportWidthCss: 1280,
          viewportHeightCss: 720,
          imageWidthPx: 2560,
          imageHeightPx: 1440,
          scrollX: 0,
          scrollY: 0,
          zoom: 1,
          deviceScaleFactor: 2,
          hostDpiScale: 1.5,
          screenshotHash: 'b'.repeat(64),
          capturedAt: 1_795_000_000_000,
        };
      },
      async sendAnnotation(payload: unknown) {
        sentLog.push(payload);
        return { annotationId: `ann-${sentLog.length}` };
      },
    },
  };
}

test('concurrent browser preview mounts keep distinct overlay identities and isolate cleanup', async () => {
  const { createPreviewSession } = await import(SESSION_MODULE);
  const { BrowserPreviewPanel } = await import(PANEL_MODULE);
  const mount = () =>
    render(() => {
      const session = createPreviewSession({ ipc: createFakeIpc().port });
      return <BrowserPreviewPanel session={session} />;
    });
  const first = mount();
  const second = mount();
  const firstId = first.container
    .querySelector('[data-webview2-surface]')
    ?.getAttribute('data-webview2-surface');
  const secondSlot = second.container.querySelector<HTMLElement>('[data-native-preview-slot]');
  const secondId = second.container
    .querySelector('[data-webview2-surface]')
    ?.getAttribute('data-webview2-surface');
  const overlay = document.createElement('div');
  const rect = {
    x: 20,
    y: 20,
    left: 20,
    top: 20,
    right: 220,
    bottom: 220,
    width: 200,
    height: 200,
    toJSON: () => ({}),
  };
  if (!secondSlot || !secondId) throw new Error('Missing second preview surface');
  secondSlot.getBoundingClientRect = () => rect;
  overlay.getBoundingClientRect = () => rect;
  document.body.append(overlay);
  const unregister = registerOverlayBounds({ kind: 'popover', element: overlay });
  try {
    setSurfacePending(secondId, true);
    expect(overlay.getAttribute('data-webview-intersecting')).toBe('true');
    expect(overlay.getAttribute('data-webview-pending')).toBe('true');
    first.unmount();
    expect(overlay.getAttribute('data-webview-intersecting')).toBe('true');
    expect(overlay.getAttribute('data-webview-pending')).toBe('true');
    expect(firstId).toBeTruthy();
    expect(firstId).not.toBe(secondId);
  } finally {
    unregister();
    overlay.remove();
  }
});

describe('S5.19 accessible BrowserPreviewPanel across 4 locales (RED until S5.22)', () => {
  test('renders localized controls and disclaimers across en, zh-Hans, zh-Hant and ja', async () => {
    const { createPreviewSession } = (await import(SESSION_MODULE)) as {
      createPreviewSession: (opts: Record<string, unknown>) => {
        loadStatus(): Promise<void>;
        selectDevice(id: string): void;
      };
    };
    const { BrowserPreviewPanel } = (await import(PANEL_MODULE)) as {
      BrowserPreviewPanel: Component<{
        session: unknown;
        locale?: SupportedLocale;
        coveredBySheet?: boolean;
        streamingOutput?: string;
      }>;
    };

    const locales: readonly SupportedLocale[] = ['en', 'zh-Hans', 'zh-Hant', 'ja'];
    for (const locale of locales) {
      const fake = createFakeIpc({
        kind: 'pinned_chromium_independent',
        certificationKind: 'independent_chromium_fidelity',
      });
      const session = createPreviewSession({ ipc: fake.port, hostDpiScale: 1.5 });
      await session.loadStatus();
      session.selectDevice('mobile-iphone-emulated');

      const i18n = createI18n(locale);
      const rendered = render(() => (
        <PrimitiveI18nProvider i18n={i18n}>
          <BrowserPreviewPanel session={session} locale={locale} streamingOutput="token-chunk-1" />
        </PrimitiveI18nProvider>
      ));

      const text = rendered.container.textContent ?? '';
      expect(text).toContain(i18n.t('preview.title' as never));
      expect(text).toContain(i18n.t('preview.status.independentChromium' as never));
      expect(text).toContain(i18n.t('preview.status.emulatedNotRealDevice' as never));
      expect(text).not.toContain('preview.title');

      const streamingRegion = rendered.container.querySelector('[data-streaming-output="true"]');
      expect(streamingRegion?.getAttribute('aria-live')).toBe('off');

      const politeStatus = rendered.container.querySelector('[role="status"]');
      expect(politeStatus?.getAttribute('aria-live')).toBe('polite');
      cleanup();
    }
  }, 15_000);

  test('disables freeze/send on blocked verdict and supports full keyboard annotation + explicit send flow', async () => {
    const { createPreviewSession } = (await import(SESSION_MODULE)) as {
      createPreviewSession: (opts: Record<string, unknown>) => {
        loadStatus(): Promise<void>;
        frozenFrame(): FrozenFrameMetadata | null;
      };
    };
    const { BrowserPreviewPanel } = (await import(PANEL_MODULE)) as {
      BrowserPreviewPanel: Component<{
        session: unknown;
        locale?: SupportedLocale;
        coveredBySheet?: boolean;
        streamingOutput?: string;
      }>;
    };

    // Blocked target disables automation buttons and surfaces warning badge.
    const blockedFake = createFakeIpc({
      isolationVerdict: 'blocked',
      blockedReasonCode: 'isolation_blocked',
    });
    const blockedSession = createPreviewSession({ ipc: blockedFake.port, hostDpiScale: 1.5 });
    await blockedSession.loadStatus();
    const i18n = createI18n('en');

    const blockedView = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <BrowserPreviewPanel session={blockedSession} locale="en" />
      </PrimitiveI18nProvider>
    ));
    expect(blockedView.container.textContent).toContain(i18n.t('preview.status.blocked' as never));
    const blockedFreeze = blockedView.getByRole('button', {
      name: i18n.t('preview.freeze.start' as never),
    }) as HTMLButtonElement;
    expect(blockedFreeze.disabled).toBe(true);
    cleanup();

    // Proven target supports keyboard placement, send dialog preview and focus traversal.
    const fake = createFakeIpc({ isolationVerdict: 'proven' });
    const nativeStates: boolean[] = [];
    const session = createPreviewSession({
      ipc: fake.port,
      hostDpiScale: 1.5,
      onNativeVisibilityChange: (visible: boolean) => nativeStates.push(visible),
    });
    await session.loadStatus();

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <BrowserPreviewPanel session={session} locale="en" coveredBySheet={false} />
      </PrimitiveI18nProvider>
    ));

    // Focus traversal into preview and back.
    const enterPreviewBtn = view.getByRole('button', {
      name: i18n.t('preview.focus.enterPreview' as never),
    });
    fireEvent.click(enterPreviewBtn);
    await Promise.resolve();
    expect(fake.focusLog).toHaveLength(1);

    // Freeze frame, place a box via keyboard, commit with Enter.
    const freezeBtn = view.getByRole('button', {
      name: i18n.t('preview.freeze.start' as never),
    });
    fireEvent.click(freezeBtn);
    await Promise.resolve();
    await Promise.resolve();
    expect(session.frozenFrame()).not.toBeNull();

    const startKeyboardBtn = view.getByRole('button', {
      name: i18n.t('preview.overlay.keyboardStart' as never),
    });
    fireEvent.click(startKeyboardBtn);

    const canvas = view.container.querySelector('[data-annotation-canvas="true"]') as HTMLElement;
    expect(canvas).not.toBeNull();
    fireEvent.keyDown(canvas, { key: 'ArrowRight' });
    fireEvent.keyDown(canvas, { key: 'ArrowDown', shiftKey: true });
    fireEvent.keyDown(canvas, { key: 'Enter' });

    const noteInput = view.getByLabelText(
      i18n.t('preview.note.label' as never),
    ) as HTMLInputElement;
    fireEvent.input(noteInput, { target: { value: 'Align mobile button' } });

    for (const toolKey of [
      'preview.tools.freehand',
      'preview.tools.arrow',
      'preview.tools.text',
    ] as const) {
      fireEvent.click(view.getByRole('button', { name: i18n.t(toolKey as never) }));
      fireEvent.click(startKeyboardBtn);
      fireEvent.keyDown(canvas, { key: 'Enter' });
    }

    fireEvent.click(startKeyboardBtn);
    fireEvent.click(
      view.getByRole('button', { name: i18n.t('preview.overlay.keyboardCancel' as never) }),
    );

    const renderedShapes = view.container.querySelectorAll('[data-annotation-shape]');
    expect(renderedShapes.length).toBe(4);
    expect(view.container.querySelector('[data-annotation-shape="box"]')).not.toBeNull();
    expect(view.container.querySelector('[data-annotation-shape="freehand"]')).not.toBeNull();
    expect(view.container.querySelector('[data-annotation-shape="arrow"]')).not.toBeNull();
    expect(view.container.querySelector('[data-annotation-shape="text"]')).not.toBeNull();

    // Rotate device and exercise explicit focus return to toolbar.
    fireEvent.click(view.getByRole('button', { name: i18n.t('preview.device.rotate' as never) }));
    fireEvent.click(
      view.getByRole('button', { name: i18n.t('preview.focus.returnToShell' as never) }),
    );

    // Open send preview dialog: hides native preview and requires explicit confirm.
    const reviewSendBtn = view.getByRole('button', {
      name: i18n.t('preview.send.review' as never),
    });
    fireEvent.click(reviewSendBtn);
    await Promise.resolve();
    expect(fake.sentLog).toHaveLength(0);
    expect(nativeStates.at(-1)).toBe(false);

    const viewport = view.container.querySelector('[data-native-preview-slot="true"]');
    expect(viewport?.getAttribute('aria-hidden')).toBe('true');
    expect(viewport?.getAttribute('data-native-preview-hidden')).toBe('true');

    const confirmBtn = view.getByRole('button', {
      name: i18n.t('preview.dialog.confirm' as never),
    });
    fireEvent.click(confirmBtn);
    await Promise.resolve();
    await Promise.resolve();
    expect(fake.sentLog).toHaveLength(1);

    fireEvent.click(view.getByRole('button', { name: i18n.t('preview.overlay.clear' as never) }));
    expect(view.container.querySelectorAll('[data-annotation-shape]').length).toBe(0);

    fireEvent.click(view.getByRole('button', { name: i18n.t('preview.url.open' as never) }));
    await Promise.resolve();
    cleanup();
  });

  test('hides native preview surface when coveredBySheet is true or inspector sheet opens', async () => {
    const { createPreviewSession } = (await import(SESSION_MODULE)) as {
      createPreviewSession: (opts: Record<string, unknown>) => {
        loadStatus(): Promise<void>;
      };
    };
    const { BrowserPreviewPanel } = (await import(PANEL_MODULE)) as {
      BrowserPreviewPanel: Component<{
        session: unknown;
        locale?: SupportedLocale;
        coveredBySheet?: boolean;
      }>;
    };

    const fake = createFakeIpc({ isolationVerdict: 'proven' });
    const nativeStates: boolean[] = [];
    const session = createPreviewSession({
      ipc: fake.port,
      hostDpiScale: 1.5,
      onNativeVisibilityChange: (visible: boolean) => nativeStates.push(visible),
    });
    await session.loadStatus();

    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <BrowserPreviewPanel session={session} locale="en" coveredBySheet={true} />
      </PrimitiveI18nProvider>
    ));

    const viewport = view.container.querySelector('[data-native-preview-slot="true"]');
    expect(viewport?.getAttribute('aria-hidden')).toBe('true');
    expect(viewport?.getAttribute('data-native-preview-hidden')).toBe('true');
    expect(nativeStates.at(-1)).toBe(false);
    expect(fake.visibilityLog.at(-1)).toBe(false);
    cleanup();

    const fake2 = createFakeIpc({ isolationVerdict: 'proven' });
    const session2 = createPreviewSession({ ipc: fake2.port, hostDpiScale: 1.5 });
    await session2.loadStatus();
    const view2 = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <BrowserPreviewPanel session={session2} locale="en" coveredBySheet={false} />
      </PrimitiveI18nProvider>
    ));
    const slot2 = view2.container.querySelector('[data-native-preview-slot="true"]');
    expect(slot2?.getAttribute('data-native-preview-hidden')).toBe('false');
    fireEvent.click(view2.getByRole('button', { name: i18n.t('preview.inspector.open' as never) }));
    expect(slot2?.getAttribute('data-native-preview-hidden')).toBe('true');
    expect(slot2?.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(view2.getByRole('button', { name: i18n.t('primitive.close') }));
    expect(slot2?.getAttribute('data-native-preview-hidden')).toBe('false');
    cleanup();
  });

  test('renders compact chrome layout with toolbar icon toggles when chrome prop is wired', async () => {
    const { createPreviewSession } = (await import(SESSION_MODULE)) as {
      createPreviewSession: (opts: Record<string, unknown>) => {
        loadStatus(): Promise<void>;
        frozenFrame(): FrozenFrameMetadata | null;
      };
    };
    const { BrowserPreviewPanel } = (await import(PANEL_MODULE)) as {
      BrowserPreviewPanel: Component<{
        session: unknown;
        locale?: SupportedLocale;
        chrome?: unknown;
      }>;
    };

    const fake = createFakeIpc({ isolationVerdict: 'proven' });
    const session = createPreviewSession({ ipc: fake.port, hostDpiScale: 1.5 });
    await session.loadStatus();

    const tab: PreviewTabSnapshot = {
      tabId: 'preview-1',
      label: 'preview-1',
      url: 'http://127.0.0.1:4173/',
      title: '127.0.0.1',
      faviconUrl: null,
      generation: 1,
      loading: false,
      canGoBack: false,
      canGoForward: false,
    };
    const recording = createRecordingPreviewTabIpc(({ cmd }) =>
      cmd === 'tab_list' ? { tabs: [tab], activeTabId: tab.tabId } : undefined,
    );
    const { listTabs, openTab, closeTab, switchTab, setZoom, setTheme, subscribeTabEvents } =
      recording.port;
    if (
      !listTabs ||
      !openTab ||
      !closeTab ||
      !switchTab ||
      !setZoom ||
      !setTheme ||
      !subscribeTabEvents
    ) {
      throw new Error('Recording IPC is missing preview tab commands');
    }
    const tabSession = createPreviewTabSession({
      ipc: {
        ...recording.port,
        listTabs,
        openTab,
        closeTab,
        switchTab,
        setZoom,
        setTheme,
        subscribeTabEvents,
      },
    });
    await tabSession.loadTabs();

    const backing = new Map<string, string>();
    const history = createPreviewHistory({
      projectId: 'chrome-test',
      storage: {
        getItem: (key) => backing.get(key) ?? null,
        setItem: (key, value) => void backing.set(key, value),
        removeItem: (key) => void backing.delete(key),
      },
    });
    const [findOpen, setFindOpen] = createSignal(false);
    const i18n = createI18n('en');

    try {
      const view = render(() => (
        <PrimitiveI18nProvider i18n={i18n}>
          <BrowserPreviewPanel
            session={session}
            locale="en"
            chrome={{
              session: tabSession,
              history,
              get findOpen() {
                return findOpen();
              },
              onOpenFind: () => setFindOpen(true),
              onCloseFind: () => setFindOpen(false),
            }}
          />
        </PrimitiveI18nProvider>
      ));

      expect(view.container.querySelector('[data-browser-chrome="true"]')).not.toBeNull();
      expect(view.getByLabelText(i18n.t('preview.title' as never))).toBeTruthy();
      expect(view.queryByRole('heading', { name: i18n.t('preview.title' as never) })).toBeNull();

      // Entering device mode opens the bar without forcing a fixed viewport.
      const deviceToggle = view.getByRole('button', {
        name: i18n.t('preview.device.label' as never),
      });
      expect(deviceToggle.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(deviceToggle);
      const rotate = view.getByRole('button', { name: i18n.t('preview.device.rotate') });
      expect((rotate as HTMLButtonElement).disabled).toBe(true);
      const preset = view.getByRole('combobox', { name: i18n.t('preview.device.label') });
      const slot = view.container.querySelector<HTMLElement>('[data-native-preview-slot]');
      if (!slot) throw new Error('Missing native viewport slot');
      slot.getBoundingClientRect = () => new window.DOMRect(0, 40, 420, 600);
      window.dispatchEvent(new window.Event('resize'));
      preset.focus();
      fireEvent.click(preset);
      const listbox = view.getByRole('listbox');
      listbox.getBoundingClientRect = () => new window.DOMRect(12, 48, 248, 320);
      const responsiveItem = view.getByRole('option', { name: /responsive/i });
      expect(responsiveItem.getAttribute('aria-selected')).toBe('true');
      // Overlapping portaled Select listbox keeps static full-pane bounds with zero overlayCutouts.
      window.dispatchEvent(new window.Event('resize'));
      expect(slot.getAttribute('data-native-preview-hidden')).toBe('false');
      await waitFor(() => {
        const latestBounds = recording.calls.filter(({ cmd }) => cmd === 'tab_set_bounds').at(-1)
          ?.args as {
          bounds?: {
            x: number;
            y: number;
            width: number;
            height: number;
            overlayCutouts?: readonly unknown[];
          };
        };
        expect(latestBounds?.bounds?.overlayCutouts).toBeUndefined();
        expect(latestBounds?.bounds).toMatchObject({ x: 0, y: 40, width: 420, height: 600 });
      });
      fireEvent.click(
        view.getByRole('option', {
          name: /iPhone 14.*390.*844/,
        }),
      );
      // Mobile preset centers the native WebView2 bounds horizontally inside the 420x600 outer slot.
      await waitFor(() =>
        expect(
          recording.calls.filter(({ cmd }) => cmd === 'tab_set_device_metrics').at(-1)?.args,
        ).toEqual({
          tabId: tab.tabId,
          metrics: {
            width: 390,
            height: 844,
            scale: 600 / 844,
            deviceScaleFactor: 3,
            mobile: true,
            touch: true,
            landscape: false,
            screenWidth: 390,
            screenHeight: 844,
            positionX: 0,
            positionY: 0,
          },
        }),
      );
      await waitFor(() => {
        const centeredMobileBounds = recording.calls
          .filter(({ cmd }) => cmd === 'tab_set_bounds')
          .at(-1)?.args as { bounds?: Record<string, number> };
        expect(centeredMobileBounds?.bounds).toEqual({
          x: 72,
          y: 40,
          width: 277,
          height: 600,
          physicalX: 72,
          physicalY: 40,
          physicalWidth: 277,
          physicalHeight: 600,
          bottomLeftRadius: 0,
          bottomRightRadius: 0,
        });
      });
      expect(deviceToggle.getAttribute('aria-pressed')).toBe('true');
      expect(document.activeElement === preset).toBe(true);
      const width = view.getByRole('spinbutton', { name: /viewport width/i }) as HTMLInputElement;
      const height = view.getByRole('spinbutton', { name: /viewport height/i }) as HTMLInputElement;
      expect([width.value, height.value]).toEqual(['390', '844']);
      expect(view.getByTitle(i18n.t('preview.device.scale')).textContent).toContain('71%');
      fireEvent.input(width, { target: { value: '500' } });
      fireEvent.keyDown(width, { key: 'Enter' });
      fireEvent.input(height, { target: { value: '700' } });
      fireEvent.blur(height);
      expect(preset.textContent).toContain('Custom');
      fireEvent.input(width, { target: { value: '0' } });
      fireEvent.blur(width);
      expect([width.value, height.value]).toEqual(['500', '700']);
      fireEvent.click(rotate);
      expect([width.value, height.value]).toEqual(['700', '500']);
      await waitFor(() =>
        expect(
          recording.calls.filter(({ cmd }) => cmd === 'tab_set_device_metrics').at(-1)?.args,
        ).toEqual({
          tabId: tab.tabId,
          metrics: {
            width: 700,
            height: 500,
            scale: 0.6,
            deviceScaleFactor: 3,
            mobile: true,
            touch: true,
            landscape: true,
            screenWidth: 700,
            screenHeight: 500,
            positionX: 0,
            positionY: 0,
          },
        }),
      );
      // Touch toggle flips touch capability independently on the active emulated device.
      const touchToggle = view.getByRole('button', { name: i18n.t('preview.device.touch') });
      expect(touchToggle.getAttribute('aria-pressed')).toBe('true');
      fireEvent.click(touchToggle);
      expect(touchToggle.getAttribute('aria-pressed')).toBe('false');
      await waitFor(() =>
        expect(
          (
            recording.calls.filter(({ cmd }) => cmd === 'tab_set_device_metrics').at(-1)?.args as {
              metrics?: { touch?: boolean };
            }
          )?.metrics?.touch,
        ).toBe(false),
      );
      fireEvent.click(touchToggle);
      await waitFor(() =>
        expect(
          (
            recording.calls.filter(({ cmd }) => cmd === 'tab_set_device_metrics').at(-1)?.args as {
              metrics?: { touch?: boolean };
            }
          )?.metrics?.touch,
        ).toBe(true),
      );

      // Rotated 700x500 (@ 0.6 => 420x300) centers vertically inside the 420x600 outer slot (top offset 150 -> y = 190).
      await waitFor(() => {
        const centeredBounds = recording.calls.filter(({ cmd }) => cmd === 'tab_set_bounds').at(-1)
          ?.args as { bounds?: Record<string, number> };
        expect(centeredBounds?.bounds).toEqual({
          x: 0,
          y: 190,
          width: 420,
          height: 300,
          physicalX: 0,
          physicalY: 190,
          physicalWidth: 420,
          physicalHeight: 300,
          bottomLeftRadius: 0,
          bottomRightRadius: 0,
        });
      });

      // Covering and uncovering re-asserts active device metrics after visibility returns.
      const countBeforeCover = recording.calls.filter(
        ({ cmd }) => cmd === 'tab_set_device_metrics',
      ).length;
      tabSession.setCovered(true);
      await Promise.resolve();
      tabSession.setCovered(false);
      await waitFor(() =>
        expect(
          recording.calls.filter(({ cmd }) => cmd === 'tab_set_device_metrics').length,
        ).toBeGreaterThan(countBeforeCover),
      );

      fireEvent.click(view.getByRole('button', { name: i18n.t('preview.browser.themeDark') }));
      await waitFor(() => expect(tabSession.theme()).toBe('dark'));
      const floatingNotices = view.container.querySelector(
        '[data-preview-floating-notices="true"]',
      );
      expect(floatingNotices).toBeNull();
      fireEvent.click(deviceToggle);
      await waitFor(() =>
        expect(
          recording.calls.filter(({ cmd }) => cmd === 'tab_set_device_metrics').at(-1)?.args,
        ).toEqual({ tabId: tab.tabId, metrics: null }),
      );
      await tabSession.captureSnapshot();
      expect(slot.getAttribute('data-native-preview-hidden')).toBe('false');
      expect(view.container.querySelector('[data-preview-snapshot="true"]')).toBeNull();

      // Freeze/Annotate icon button freezes the frame and reveals Review & send feedback.
      const freezeToggle = view.getByRole('button', {
        name: i18n.t('preview.freeze.start' as never),
      });
      fireEvent.click(freezeToggle);
      await Promise.resolve();
      await Promise.resolve();
      expect(session.frozenFrame()).not.toBeNull();
      expect(
        view.getByRole('button', { name: i18n.t('preview.send.review' as never) }),
      ).toBeTruthy();

      // Preview inspector icon button opens the sheet with isolation badge and focus actions.
      const inspectorToggle = view.getByRole('button', {
        name: i18n.t('preview.inspector.open' as never),
      });
      fireEvent.click(inspectorToggle);
      expect(
        view.getByRole('dialog', { name: i18n.t('preview.inspector.title' as never) }),
      ).toBeTruthy();
      expect(
        view.getByRole('button', { name: i18n.t('preview.focus.enterPreview' as never) }),
      ).toBeTruthy();
      expect(
        view.getByRole('button', { name: i18n.t('preview.focus.returnToShell' as never) }),
      ).toBeTruthy();
      cleanup();
    } finally {
      tabSession.dispose();
    }
  });

  test('GlobalGlassTooltip flips above its anchor to avoid overlapping a visible native preview slot', async () => {
    const view = render(() => (
      <div>
        <button type="button" title="Device Emulation">
          Trigger
        </button>
        <div data-native-preview-slot="true" data-native-preview-hidden="false" />
        <GlobalGlassTooltip />
      </div>
    ));

    const trigger = view.getByRole('button', { name: 'Trigger' });
    trigger.getBoundingClientRect = () => new window.DOMRect(650, 90, 28, 28);
    const slot = view.container.querySelector<HTMLElement>('[data-native-preview-slot="true"]');
    if (!slot) throw new Error('Missing native preview slot');
    slot.getBoundingClientRect = () => new window.DOMRect(600, 122, 500, 600);

    fireEvent.pointerOver(trigger);
    await new Promise((r) => setTimeout(r, 25));

    const liveTooltip = view.container.querySelector<HTMLElement>('[data-global-tooltip="true"]');
    expect(liveTooltip).not.toBeNull();
    const topPx = Number.parseFloat(liveTooltip?.style.top ?? '999');
    expect(topPx).toBeLessThan(90);
  });
});
