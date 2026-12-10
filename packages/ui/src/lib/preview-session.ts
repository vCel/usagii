import {
  type AnnotationSendPreview,
  type AnnotationShape,
  annotationSendPreviewSchema,
  annotationShapeSchema,
  type CssSpaceRect,
  type DeviceDescriptor,
  type FrozenFrameMetadata,
  type NormalizedRect,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import {
  type PreviewBrokerStatusSnapshot,
  PreviewIpcError,
  type PreviewIpcPort,
  type PreviewViewportBounds,
} from './preview-ipc';
import { createSyncedSignal } from './sync-signal';

export type PreviewAnnotationTool = 'box' | 'freehand' | 'arrow' | 'text';

export interface KeyboardCursorState {
  readonly active: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MixedDpiSummary {
  readonly mixed: boolean;
  readonly hostDpiScale: number;
  readonly emulatedScale: number;
  readonly backingWidthPx: number;
  readonly backingHeightPx: number;
}

export interface PreviewSessionOptions {
  readonly ipc: PreviewIpcPort;
  readonly hostDpiScale?: number;
  readonly defaultTextLabel?: string;
  readonly onNativeVisibilityChange?: (visible: boolean) => void;
}

export interface PreviewSession {
  status: Accessor<PreviewBrokerStatusSnapshot>;
  urlInput: Accessor<string>;
  device: Accessor<DeviceDescriptor>;
  mixedDpi: Accessor<MixedDpiSummary>;
  frozenFrame: Accessor<FrozenFrameMetadata | null>;
  tool: Accessor<PreviewAnnotationTool>;
  shapes: Accessor<readonly AnnotationShape[]>;
  cursor: Accessor<KeyboardCursorState>;
  noteText: Accessor<string>;
  sendPreview: Accessor<AnnotationSendPreview | null>;
  sendOpen: Accessor<boolean>;
  coveredByOverlay: Accessor<boolean>;
  nativeVisible: Accessor<boolean>;
  busy: Accessor<boolean>;
  errorCode: Accessor<string | null>;
  statusAnnouncement: Accessor<string>;
  sentCount: Accessor<number>;
  loadStatus(): Promise<void>;
  setUrlInput(url: string): void;
  navigateTo(url?: string): Promise<boolean>;
  selectDevice(presetId: string): void;
  setDeviceSize(width: number, height: number): boolean;
  rotateDevice(): void;
  toggleTouch(): void;
  toggleFreeze(): Promise<void>;
  freezeFrame(): Promise<boolean>;
  unfreezeFrame(): void;
  selectTool(tool: PreviewAnnotationTool): void;
  setNoteText(text: string): void;
  startKeyboardPlacement(): void;
  handleAnnotationKey(key: string, shiftKey?: boolean): boolean;
  addShape(shape: AnnotationShape): void;
  clearShapes(): void;
  openSendPreview(): Promise<AnnotationSendPreview | null>;
  closeSendPreview(): void;
  confirmSend(): Promise<boolean>;
  setCoveredByOverlay(covered: boolean): void;
  setBounds(bounds: PreviewViewportBounds): void;
  focusPreview(): Promise<void>;
}

export const RESPONSIVE_PREVIEW_ID = 'responsive';
export const PREVIEW_SIZE_MIN = 160;
// A square limit keeps every accepted size valid after rotation.
export const PREVIEW_SIZE_MAX = 4320;

const DESKTOP: DeviceDescriptor = {
  presetId: 'desktop-1280',
  labelKey: 'preview.preset.desktop1280',
  viewportWidth: 1280,
  viewportHeight: 720,
  deviceScaleFactor: 1,
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/140.0.0.0',
  orientation: 'landscape',
  hasTouch: false,
  isMobile: false,
};
const IPAD: DeviceDescriptor = {
  presetId: 'tablet-ipad',
  labelKey: 'preview.preset.tabletIpad',
  viewportWidth: 820,
  viewportHeight: 1180,
  deviceScaleFactor: 2,
  userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  orientation: 'portrait',
  hasTouch: true,
  isMobile: true,
  certificationNotice: 'emulated_not_real_device',
};
const IPHONE: DeviceDescriptor = {
  presetId: 'mobile-iphone-emulated',
  labelKey: 'preview.preset.mobileIphone',
  viewportWidth: 390,
  viewportHeight: 844,
  deviceScaleFactor: 3,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  orientation: 'portrait',
  hasTouch: true,
  isMobile: true,
  certificationNotice: 'emulated_not_real_device',
};
const PIXEL: DeviceDescriptor = {
  presetId: 'android-pixel-emulated',
  labelKey: 'preview.preset.androidPixel',
  viewportWidth: 412,
  viewportHeight: 915,
  deviceScaleFactor: 2.625,
  userAgent:
    'Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36',
  orientation: 'portrait',
  hasTouch: true,
  isMobile: true,
  certificationNotice: 'emulated_not_real_device',
};

function sizePreset(
  profile: DeviceDescriptor,
  presetId: string,
  labelKey: string,
  viewportWidth: number,
  viewportHeight: number,
  deviceScaleFactor = profile.deviceScaleFactor,
): DeviceDescriptor {
  return { ...profile, presetId, labelKey, viewportWidth, viewportHeight, deviceScaleFactor };
}

const RESPONSIVE = sizePreset(
  DESKTOP,
  RESPONSIVE_PREVIEW_ID,
  'preview.preset.responsive',
  1280,
  720,
);

export const UI_DEVICE_PRESET_GROUPS = [
  {
    labelKey: 'preview.device.groupResponsive',
    presets: [RESPONSIVE],
  },
  {
    labelKey: 'preview.device.groupPhones',
    presets: [
      sizePreset(IPHONE, 'iphone-se', 'preview.preset.iphoneSe', 375, 667, 2),
      IPHONE,
      sizePreset(IPHONE, 'iphone-14-pro-max', 'preview.preset.iphone14ProMax', 430, 932),
      PIXEL,
    ],
  },
  {
    labelKey: 'preview.device.groupTablets',
    presets: [
      sizePreset(IPAD, 'ipad-mini', 'preview.preset.ipadMini', 744, 1133),
      sizePreset(IPAD, 'ipad-pro', 'preview.preset.ipadPro', 1024, 1366),
      IPAD,
    ],
  },
  {
    labelKey: 'preview.device.groupDesktop',
    presets: [sizePreset(DESKTOP, 'laptop', 'preview.preset.laptop', 1440, 900), DESKTOP],
  },
] as const;

export const UI_DEVICE_PRESETS: readonly DeviceDescriptor[] = UI_DEVICE_PRESET_GROUPS.flatMap(
  ({ presets }): readonly DeviceDescriptor[] => presets,
);

export function isPreviewDimension(value: number): boolean {
  return Number.isInteger(value) && value >= PREVIEW_SIZE_MIN && value <= PREVIEW_SIZE_MAX;
}

export function computePreviewFitScale(
  device: DeviceDescriptor,
  pane: Pick<PreviewViewportBounds, 'width' | 'height'> | undefined,
): number {
  if (!pane || device.presetId === RESPONSIVE_PREVIEW_ID) return 1;
  return Math.min(1, pane.width / device.viewportWidth, pane.height / device.viewportHeight);
}

const INITIAL_STATUS: PreviewBrokerStatusSnapshot = {
  targetId: 'preview-1',
  kind: 'isolated_webview2',
  url: 'http://127.0.0.1:4173/',
  isolationVerdict: 'blocked',
  certificationKind: 'isolated_webview2_brokered',
  isWebView2Certification: false,
  isRealDeviceCertification: false,
  attachedBy: null,
  navigationGeneration: 0,
  blockedReasonCode: 'isolation_blocked',
};

const INITIAL_CURSOR: KeyboardCursorState = {
  active: false,
  x: 0.2,
  y: 0.2,
  width: 0.25,
  height: 0.2,
};

const SECRET_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]'],
  [
    /((?:password|passwd|secret|api[_-]?key|token|session|cookie)\s*[=:]\s*)([^\s&;,"']+)/gi,
    '$1[REDACTED]',
  ],
];

/** Scrubs common credentials/tokens from annotation notes before previewing or sending. */
export function redactPreviewNote(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRET_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** Rotates device orientation cleanly while keeping DPR, UA, touch and mobile flags intact. */
export function rotatePreviewDevice(device: DeviceDescriptor): DeviceDescriptor {
  return {
    ...device,
    viewportWidth: device.viewportHeight,
    viewportHeight: device.viewportWidth,
    orientation: device.orientation === 'portrait' ? 'landscape' : 'portrait',
  };
}

/** Computes host vs emulated mixed-DPI metrics without claiming physical device hardware fidelity. */
export function computeMixedDpiNotice(
  device: DeviceDescriptor,
  hostDpiScale: number,
): MixedDpiSummary {
  const safeHost = Number.isFinite(hostDpiScale) && hostDpiScale > 0 ? hostDpiScale : 1;
  return {
    mixed: Math.abs(safeHost - device.deviceScaleFactor) > 0.01,
    hostDpiScale: safeHost,
    emulatedScale: device.deviceScaleFactor,
    backingWidthPx: Math.round(device.viewportWidth * device.deviceScaleFactor),
    backingHeightPx: Math.round(device.viewportHeight * device.deviceScaleFactor),
  };
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

/** Extracts a bounded normalized rectangle for any of the 4 annotation tools. */
export function shapeToNormalizedRect(shape: AnnotationShape): NormalizedRect {
  switch (shape.tool) {
    case 'box':
      return shape.rect;
    case 'freehand': {
      let minX = 1;
      let minY = 1;
      let maxX = 0;
      let maxY = 0;
      for (const pt of shape.points) {
        minX = Math.min(minX, pt.x);
        minY = Math.min(minY, pt.y);
        maxX = Math.max(maxX, pt.x);
        maxY = Math.max(maxY, pt.y);
      }
      return {
        x: minX,
        y: minY,
        width: Math.max(0.01, clampUnit(maxX - minX)),
        height: Math.max(0.01, clampUnit(maxY - minY)),
      };
    }
    case 'arrow': {
      const minX = Math.min(shape.from.x, shape.to.x);
      const minY = Math.min(shape.from.y, shape.to.y);
      return {
        x: minX,
        y: minY,
        width: Math.max(0.01, clampUnit(Math.abs(shape.to.x - shape.from.x))),
        height: Math.max(0.01, clampUnit(Math.abs(shape.to.y - shape.from.y))),
      };
    }
    case 'text':
      return {
        x: shape.at.x,
        y: shape.at.y,
        width: 0.01,
        height: 0.01,
      };
  }
}

/** Projects normalized [0..1] geometry onto document CSS coordinates matching M5 engine transforms. */
export function normalizedRectToCss(
  rect: NormalizedRect,
  frame: FrozenFrameMetadata,
): CssSpaceRect {
  return {
    x: frame.scrollX + (rect.x * frame.viewportWidthCss) / frame.zoom,
    y: frame.scrollY + (rect.y * frame.viewportHeightCss) / frame.zoom,
    width: (rect.width * frame.viewportWidthCss) / frame.zoom,
    height: (rect.height * frame.viewportHeightCss) / frame.zoom,
  };
}

function unionNormalizedRect(rects: readonly NormalizedRect[]): NormalizedRect {
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return {
    x: clampUnit(minX),
    y: clampUnit(minY),
    width: clampUnit(maxX - minX),
    height: clampUnit(maxY - minY),
  };
}

export function validateTargetUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PreviewIpcError('invalid_url');
  }
  if (parsed.protocol === 'tauri:') {
    throw new PreviewIpcError('forbidden_target');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PreviewIpcError('invalid_url');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'tauri.localhost' || host.endsWith('.tauri.localhost')) {
    throw new PreviewIpcError('forbidden_target');
  }
  if ((host === 'localhost' || host === '127.0.0.1' || host === '::1') && parsed.port === '1420') {
    throw new PreviewIpcError('forbidden_target');
  }
  return parsed.toString();
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const raw = (error as { code?: unknown }).code;
    if (typeof raw === 'string' && raw.length > 0) {
      return raw;
    }
  }
  return 'operation_failed';
}

function buildFallbackFrame(
  status: PreviewBrokerStatusSnapshot,
  device: DeviceDescriptor,
  hostDpiScale: number,
): FrozenFrameMetadata {
  return {
    targetId: status.targetId,
    frameId: `frame-${status.navigationGeneration}`,
    navigationGeneration: status.navigationGeneration,
    pageUrl: status.url,
    viewportWidthCss: device.viewportWidth,
    viewportHeightCss: device.viewportHeight,
    imageWidthPx: Math.round(device.viewportWidth * device.deviceScaleFactor),
    imageHeightPx: Math.round(device.viewportHeight * device.deviceScaleFactor),
    scrollX: 0,
    scrollY: 0,
    zoom: 1,
    deviceScaleFactor: device.deviceScaleFactor,
    hostDpiScale,
    screenshotHash: '0'.repeat(64),
    capturedAt: Date.now(),
  };
}

/** Reactive SolidJS state machine for M5 preview isolation, devices, frozen annotations and explicit send. */
export function createPreviewSession(options: PreviewSessionOptions): PreviewSession {
  const hostDpi = options.hostDpiScale ?? 1;
  const defaultLabel = options.defaultTextLabel ?? 'UI annotation';
  const [status, setStatus] = createSyncedSignal<PreviewBrokerStatusSnapshot>(INITIAL_STATUS);
  const [urlInput, setUrlInput] = createSyncedSignal(INITIAL_STATUS.url);
  const [device, setDevice] = createSyncedSignal<DeviceDescriptor>(RESPONSIVE);
  const [frozenFrame, setFrozenFrame] = createSyncedSignal<FrozenFrameMetadata | null>(null);
  const [tool, setTool] = createSyncedSignal<PreviewAnnotationTool>('box');
  const [shapes, setShapes] = createSyncedSignal<readonly AnnotationShape[]>([]);
  const [cursor, setCursor] = createSyncedSignal<KeyboardCursorState>(INITIAL_CURSOR);
  const [noteText, setNoteText] = createSyncedSignal('');
  const [sendPreview, setSendPreview] = createSyncedSignal<AnnotationSendPreview | null>(null);
  const [sendOpen, setSendOpen] = createSyncedSignal(false);
  const [coveredByOverlay, setCoveredSignal] = createSyncedSignal(false);
  const [nativeVisible, setNativeVisible] = createSyncedSignal(true);
  const [busy, setBusy] = createSyncedSignal(false);
  const [errorCode, setErrorCode] = createSyncedSignal<string | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = createSyncedSignal('');
  const [sentCount, setSentCount] = createSyncedSignal(0);
  // M5 fix: the isolated WebView2 child webview must be opened before the first navigate.
  // Recreated sessions start unopened; loadStatus adopts a backend-reported webview.
  let windowOpened = false;
  let latestBounds: PreviewViewportBounds | null = null;

  const mixedDpi = (): MixedDpiSummary => computeMixedDpiNotice(device(), hostDpi);

  function syncNativeVisibility(shouldShow: boolean): void {
    if (nativeVisible() === shouldShow) {
      return;
    }
    setNativeVisible(shouldShow);
    options.onNativeVisibilityChange?.(shouldShow);
    if (shouldShow && windowOpened && latestBounds !== null) {
      void options.ipc.setBounds?.(latestBounds).catch(() => {
        // Bounds sync is best-effort.
      });
    }
    void options.ipc.setVisibility(shouldShow).catch(() => {
      // Native visibility best-effort sync; UI continues masking surface via aria-hidden.
    });
    if (!shouldShow) {
      setStatusAnnouncement('preview.announce.nativeHidden');
    }
  }

  function refreshVisibility(): void {
    syncNativeVisibility(!coveredByOverlay() && !sendOpen());
  }

  async function loadStatus(): Promise<void> {
    setBusy(true);
    try {
      const next = await options.ipc.getStatus();
      setStatus(next);
      // Adopt an already-open isolated window reported by the backend.
      windowOpened = next.targetId.length > 0 && next.attachedBy !== null;
      setUrlInput(next.url);
      setErrorCode(
        next.isolationVerdict === 'blocked'
          ? (next.blockedReasonCode ?? 'isolation_blocked')
          : null,
      );
    } catch (error) {
      setErrorCode(errorCodeOf(error));
    } finally {
      setBusy(false);
    }
  }

  async function navigateTo(rawUrl?: string): Promise<boolean> {
    if (status().isolationVerdict === 'blocked') {
      setErrorCode('isolation_blocked');
      return false;
    }
    let normalizedUrl: string;
    try {
      normalizedUrl = validateTargetUrl(rawUrl ?? urlInput());
    } catch (error) {
      setErrorCode(errorCodeOf(error));
      return false;
    }
    setBusy(true);
    try {
      // First navigation must call preview_open so the isolated WebView2 child webview
      // is created and the broker bound; later navigations use preview_navigate.
      const next = windowOpened
        ? await options.ipc.navigate(normalizedUrl, latestBounds ?? undefined)
        : await options.ipc.openPreview(normalizedUrl, latestBounds ?? undefined);
      if (!windowOpened) {
        windowOpened = true;
      }
      setStatus(next);
      setUrlInput(next.url);
      setFrozenFrame(null);
      setShapes([]);
      setSendPreview(null);
      setSendOpen(false);
      setErrorCode(null);
      setStatusAnnouncement('preview.announce.navigated');
      refreshVisibility();
      return true;
    } catch (error) {
      setErrorCode(errorCodeOf(error));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function selectDevice(presetId: string): void {
    const found = UI_DEVICE_PRESETS.find((d) => d.presetId === presetId);
    if (!found) {
      return;
    }
    // Re-selecting a preset also lets the live tab retry a failed native override.
    setDevice({ ...found });
  }

  function rotateDevice(): void {
    setDevice((curr) =>
      curr.presetId === RESPONSIVE_PREVIEW_ID ? curr : rotatePreviewDevice(curr),
    );
  }

  function toggleTouch(): void {
    setDevice((curr) => ({ ...curr, hasTouch: !curr.hasTouch }));
  }

  function setDeviceSize(width: number, height: number): boolean {
    if (!isPreviewDimension(width) || !isPreviewDimension(height)) return false;
    setDevice((current) => {
      if (
        current.viewportWidth === width &&
        current.viewportHeight === height &&
        current.presetId !== RESPONSIVE_PREVIEW_ID
      )
        return current;
      return {
        ...current,
        presetId: 'custom',
        labelKey: 'preview.preset.custom',
        viewportWidth: width,
        viewportHeight: height,
        orientation: width >= height ? 'landscape' : 'portrait',
      };
    });
    return true;
  }

  async function freezeFrame(): Promise<boolean> {
    if (status().isolationVerdict === 'blocked') {
      setErrorCode('isolation_blocked');
      return false;
    }
    setBusy(true);
    try {
      const latest = await options.ipc.getStatus();
      setStatus(latest);
      if (latest.isolationVerdict === 'blocked') {
        setErrorCode(latest.blockedReasonCode ?? 'isolation_blocked');
        return false;
      }
      const captured = options.ipc.captureFrozenFrame
        ? await options.ipc.captureFrozenFrame()
        : buildFallbackFrame(latest, device(), hostDpi);
      setFrozenFrame(captured);
      setShapes([]);
      setSendPreview(null);
      setErrorCode(null);
      setStatusAnnouncement('preview.announce.frozen');
      return true;
    } catch (error) {
      setErrorCode(errorCodeOf(error));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function unfreezeFrame(): void {
    setFrozenFrame(null);
    setCursor(INITIAL_CURSOR);
    setSendPreview(null);
    setSendOpen(false);
    refreshVisibility();
    setStatusAnnouncement('preview.announce.unfrozen');
  }

  async function toggleFreeze(): Promise<void> {
    if (frozenFrame()) {
      unfreezeFrame();
      return;
    }
    await freezeFrame();
  }

  function startKeyboardPlacement(): void {
    if (!frozenFrame() || status().isolationVerdict === 'blocked') {
      setErrorCode(status().isolationVerdict === 'blocked' ? 'isolation_blocked' : 'not_frozen');
      return;
    }
    setCursor({ ...INITIAL_CURSOR, active: true });
    setErrorCode(null);
    setStatusAnnouncement('preview.announce.placementStarted');
  }

  function addShape(shape: AnnotationShape): void {
    const valid = annotationShapeSchema.parse(shape);
    setShapes((prev) => [...prev, valid]);
    setStatusAnnouncement('preview.announce.shapeCommitted');
  }

  function commitKeyboardCursor(): void {
    const c = cursor();
    const x2 = clampUnit(c.x + c.width);
    const y2 = clampUnit(c.y + c.height);
    const currentTool = tool();
    if (currentTool === 'box') {
      addShape({
        tool: 'box',
        rect: { x: c.x, y: c.y, width: Math.max(0.02, c.width), height: Math.max(0.02, c.height) },
      });
    } else if (currentTool === 'freehand') {
      addShape({
        tool: 'freehand',
        points: [
          { x: c.x, y: c.y },
          { x: clampUnit((c.x + x2) / 2), y: y2 },
          { x: x2, y: c.y },
        ],
      });
    } else if (currentTool === 'arrow') {
      addShape({
        tool: 'arrow',
        from: { x: c.x, y: c.y },
        to: { x: x2, y: y2 },
      });
    } else {
      const label = noteText().trim() || defaultLabel;
      addShape({
        tool: 'text',
        at: { x: c.x, y: c.y },
        label,
      });
    }
    setCursor((prev) => ({ ...prev, active: false }));
  }

  function handleAnnotationKey(key: string, shiftKey = false): boolean {
    const c = cursor();
    if (!c.active) {
      return false;
    }
    const step = 0.04;
    if (key === 'Escape') {
      setCursor((prev) => ({ ...prev, active: false }));
      setStatusAnnouncement('preview.announce.placementCancelled');
      return true;
    }
    if (key === 'Enter' || key === ' ') {
      commitKeyboardCursor();
      return true;
    }
    if (key === 'ArrowRight') {
      setCursor((prev) =>
        shiftKey
          ? { ...prev, width: clampUnit(Math.max(0.04, prev.width + step)) }
          : { ...prev, x: clampUnit(prev.x + step) },
      );
      return true;
    }
    if (key === 'ArrowLeft') {
      setCursor((prev) =>
        shiftKey
          ? { ...prev, width: clampUnit(Math.max(0.04, prev.width - step)) }
          : { ...prev, x: clampUnit(prev.x - step) },
      );
      return true;
    }
    if (key === 'ArrowDown') {
      setCursor((prev) =>
        shiftKey
          ? { ...prev, height: clampUnit(Math.max(0.04, prev.height + step)) }
          : { ...prev, y: clampUnit(prev.y + step) },
      );
      return true;
    }
    if (key === 'ArrowUp') {
      setCursor((prev) =>
        shiftKey
          ? { ...prev, height: clampUnit(Math.max(0.04, prev.height - step)) }
          : { ...prev, y: clampUnit(prev.y - step) },
      );
      return true;
    }
    return false;
  }

  function validateAndBuildPreview(
    liveStatus: PreviewBrokerStatusSnapshot,
  ): AnnotationSendPreview | null {
    const frame = frozenFrame();
    if (!frame || shapes().length === 0) {
      setErrorCode('not_frozen');
      return null;
    }
    setStatus(liveStatus);
    if (liveStatus.isolationVerdict === 'blocked') {
      setErrorCode(liveStatus.blockedReasonCode ?? 'isolation_blocked');
      return null;
    }
    if (
      liveStatus.navigationGeneration !== frame.navigationGeneration ||
      liveStatus.url !== frame.pageUrl
    ) {
      setErrorCode('stale_navigation');
      return null;
    }
    const normRects = shapes().map(shapeToNormalizedRect);
    const boundingRegionNorm = unionNormalizedRect(normRects);
    const boundingRegionCss = normalizedRectToCss(boundingRegionNorm, frame);
    return annotationSendPreviewSchema.parse({
      targetId: frame.targetId,
      frameId: frame.frameId,
      navigationGeneration: frame.navigationGeneration,
      screenshotHash: frame.screenshotHash,
      boundingRegionNorm,
      boundingRegionCss,
      shapeCount: shapes().length,
      redactedText: redactPreviewNote(noteText()),
      autoForwardToProvider: false,
    });
  }

  async function openSendPreview(): Promise<AnnotationSendPreview | null> {
    if (!frozenFrame() || shapes().length === 0) {
      setErrorCode('not_frozen');
      setSendOpen(false);
      refreshVisibility();
      return null;
    }
    setBusy(true);
    try {
      const liveStatus = await options.ipc.getStatus();
      const preview = validateAndBuildPreview(liveStatus);
      if (!preview) {
        setSendOpen(false);
        refreshVisibility();
        return null;
      }
      setSendPreview(preview);
      setSendOpen(true);
      setErrorCode(null);
      refreshVisibility();
      return preview;
    } catch (error) {
      setErrorCode(errorCodeOf(error));
      return null;
    } finally {
      setBusy(false);
    }
  }

  function closeSendPreview(): void {
    setSendOpen(false);
    refreshVisibility();
  }

  async function confirmSend(): Promise<boolean> {
    const frame = frozenFrame();
    if (!frame || shapes().length === 0) {
      setErrorCode('not_frozen');
      setSendOpen(false);
      refreshVisibility();
      return false;
    }
    setBusy(true);
    try {
      const liveStatus = await options.ipc.getStatus();
      const preview = validateAndBuildPreview(liveStatus);
      if (!preview) {
        setSendOpen(false);
        refreshVisibility();
        return false;
      }
      const cssMapping = shapes().map((s) => normalizedRectToCss(shapeToNormalizedRect(s), frame));
      if (options.ipc.sendAnnotation) {
        await options.ipc.sendAnnotation({
          preview,
          shapes: shapes(),
          cssMapping,
        });
      }
      setSentCount((n) => n + 1);
      setSendPreview(preview);
      setSendOpen(false);
      setErrorCode(null);
      setStatusAnnouncement('preview.announce.sent');
      refreshVisibility();
      return true;
    } catch (error) {
      setErrorCode(errorCodeOf(error));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function setCoveredByOverlay(covered: boolean): void {
    setCoveredSignal(covered);
    refreshVisibility();
  }

  function setBounds(bounds: PreviewViewportBounds): void {
    latestBounds = bounds;
    if (windowOpened && nativeVisible()) {
      void options.ipc.setBounds?.(bounds).catch(() => {
        // Bounds sync is best-effort.
      });
    }
  }

  async function focusPreview(): Promise<void> {
    try {
      await options.ipc.focusPreview();
      setErrorCode(null);
    } catch (error) {
      setErrorCode(errorCodeOf(error));
    }
  }

  return {
    status,
    urlInput,
    device,
    mixedDpi,
    frozenFrame,
    tool,
    shapes,
    cursor,
    noteText,
    sendPreview,
    sendOpen,
    coveredByOverlay,
    nativeVisible,
    busy,
    errorCode,
    statusAnnouncement,
    sentCount,
    loadStatus,
    setUrlInput,
    navigateTo,
    selectDevice,
    setDeviceSize,
    rotateDevice,
    toggleTouch,
    toggleFreeze,
    freezeFrame,
    unfreezeFrame,
    selectTool: setTool,
    setNoteText,
    startKeyboardPlacement,
    handleAnnotationKey,
    addShape,
    clearShapes: () => setShapes([]),
    openSendPreview,
    closeSendPreview,
    confirmSend,
    setCoveredByOverlay,
    setBounds,
    focusPreview,
  };
}
