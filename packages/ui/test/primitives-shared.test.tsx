import { beforeAll, describe, expect, test } from 'bun:test';
import { render } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import type { Accessor } from 'solid-js';
import { CATALOGS, createI18n, type I18nInstance } from '../src/i18n/catalog';
import type { CatalogKey, CatalogParams, SupportedLocale } from '../src/i18n/types';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

const SHARED_MODULE = '../src/components/primitives/shared';

type TranslateFn = (key: CatalogKey, params?: CatalogParams) => string;

type IconComponent = () => JSX.Element;

interface SharedModule {
  readonly PrimitiveI18nProvider: (props: {
    i18n: I18nInstance;
    children: JSX.Element;
  }) => JSX.Element;
  readonly usePrimitiveTranslate: (
    localeProp?: Accessor<SupportedLocale | undefined>,
  ) => TranslateFn;
  readonly createPrimitiveId: (prefix: string, explicitId?: string) => string;
  readonly SpinnerIcon: IconComponent;
  readonly WarningIcon: IconComponent;
  readonly ErrorIcon: IconComponent;
  readonly InfoIcon: IconComponent;
  readonly SuccessIcon: IconComponent;
  readonly ElevatedIcon: IconComponent;
  readonly NeutralIcon: IconComponent;
  readonly CloseIcon: IconComponent;
  readonly CheckIcon: IconComponent;
  readonly ChevronDownIcon: IconComponent;
  readonly PrimitiveStatusNote: (props: {
    id?: string;
    text?: string;
    loading?: boolean;
    locale?: SupportedLocale;
  }) => JSX.Element;
  readonly PrimitiveErrorNote: (props: { id?: string; message: string }) => JSX.Element;
  readonly clampFloatingPopover: (panelEl: HTMLElement | null | undefined) => void;
  readonly POPOVER_SURFACE_CLASS: string;
  readonly UNIVERSAL_PILL_FIELD_CLASS: string;
  readonly UNIVERSAL_BARE_INPUT_CLASS: string;
}

const ICON_NAMES = [
  'SpinnerIcon',
  'WarningIcon',
  'ErrorIcon',
  'InfoIcon',
  'SuccessIcon',
  'ElevatedIcon',
  'NeutralIcon',
  'CloseIcon',
  'CheckIcon',
  'ChevronDownIcon',
] as const satisfies (keyof SharedModule)[];

let shared: SharedModule;

beforeAll(async () => {
  shared = (await import(SHARED_MODULE)) as unknown as SharedModule;
});

describe('PrimitiveI18nProvider and usePrimitiveTranslate', () => {
  test('translates reactively across all four supported locales inside the provider', () => {
    const i18n = createI18n('en');
    let t!: TranslateFn;

    function Probe() {
      t = shared.usePrimitiveTranslate();
      return (
        <>
          <span data-testid="close">{t('primitive.close')}</span>
          <span data-testid="warning">{t('badge.warningLabel')}</span>
        </>
      );
    }

    const { getByTestId } = render(() => (
      <shared.PrimitiveI18nProvider i18n={i18n}>
        <Probe />
      </shared.PrimitiveI18nProvider>
    ));

    expect(getByTestId('close').textContent).toBe(CATALOGS.en['primitive.close']);
    expect(getByTestId('warning').textContent).toBe(CATALOGS.en['badge.warningLabel']);

    for (const locale of ['zh-Hans', 'zh-Hant', 'ja'] as const) {
      i18n.setLocale(locale);
      expect(getByTestId('close').textContent).toBe(CATALOGS[locale]['primitive.close']);
      expect(getByTestId('warning').textContent).toBe(CATALOGS[locale]['badge.warningLabel']);
    }
  });

  test('prefers the locale accessor prop over the document lang outside any provider', () => {
    document.documentElement.lang = 'ja';
    const [locale, setLocale] = createSignal<SupportedLocale | undefined>('zh-Hans');
    let t!: TranslateFn;

    function Probe() {
      t = shared.usePrimitiveTranslate(locale);
      return <span data-testid="close">{t('primitive.close')}</span>;
    }

    const { getByTestId } = render(() => <Probe />);

    expect(getByTestId('close').textContent).toBe(CATALOGS['zh-Hans']['primitive.close']);

    setLocale('ja');
    expect(getByTestId('close').textContent).toBe(CATALOGS.ja['primitive.close']);
  });

  test('resolves the document lang through resolveLocale outside any provider', () => {
    document.documentElement.lang = 'zh-TW';
    let t!: TranslateFn;

    function Probe() {
      t = shared.usePrimitiveTranslate();
      return <span data-testid="close">{t('primitive.close')}</span>;
    }

    const { getByTestId } = render(() => <Probe />);

    expect(getByTestId('close').textContent).toBe(CATALOGS['zh-Hant']['primitive.close']);
  });

  test('falls back to English when the document lang is unsupported', () => {
    document.documentElement.lang = 'fr-FR';
    let t!: TranslateFn;

    function Probe() {
      t = shared.usePrimitiveTranslate();
      return <span data-testid="close">{t('primitive.close')}</span>;
    }

    const { getByTestId } = render(() => <Probe />);

    expect(getByTestId('close').textContent).toBe(CATALOGS.en['primitive.close']);
  });
});

describe('createPrimitiveId', () => {
  test('returns an explicit id verbatim', () => {
    expect(shared.createPrimitiveId('input', 'custom-id')).toBe('custom-id');
  });

  test('generates deterministic unique ids per prefix', () => {
    const first = shared.createPrimitiveId('list');
    const second = shared.createPrimitiveId('list');

    expect(first).toMatch(/^ura-list-[1-9][0-9]*$/);
    expect(second).toMatch(/^ura-list-[1-9][0-9]*$/);
    expect(second).not.toBe(first);
    expect(shared.createPrimitiveId('menu')).toMatch(/^ura-menu-[1-9][0-9]*$/);
  });
});

describe('primitive icon set', () => {
  test('renders every icon as a 20x20 2px rounded-cap hidden svg', () => {
    for (const name of ICON_NAMES) {
      const Icon = shared[name];
      const { container } = render(() => <Icon />);
      const svg = container.querySelector('svg');
      expect(svg, `${name} should render an inline svg`).toBeTruthy();
      expect(svg?.getAttribute('width')).toBe('20');
      expect(svg?.getAttribute('height')).toBe('20');
      expect(svg?.getAttribute('viewBox')).toBe('0 0 20 20');
      expect(svg?.getAttribute('aria-hidden')).toBe('true');
      expect(svg?.getAttribute('stroke-width')).toBe('2');
      expect(svg?.getAttribute('stroke-linecap')).toBe('round');
      const cls = svg?.getAttribute('class') ?? '';
      expect(cls.includes('stroke-icon')).toBe(true);
      expect(cls.includes('shrink-0')).toBe(true);
      expect(svg?.querySelector('path, circle, line, polyline, rect, ellipse')).toBeTruthy();
    }
  });

  test('spinner animates but honors reduced motion', () => {
    const { container } = render(() => <shared.SpinnerIcon />);
    const cls = container.querySelector('svg')?.getAttribute('class') ?? '';

    expect(cls.includes('animate-spin')).toBe(true);
    expect(cls.includes('motion-reduce:animate-none')).toBe(true);
    expect(cls.includes('ura-motion-shimmer')).toBe(true);
  });
});

describe('PrimitiveStatusNote', () => {
  test('renders role=status with a spinner and the localized loading fallback', () => {
    document.documentElement.lang = 'en';
    const { getByRole } = render(() => <shared.PrimitiveStatusNote loading />);
    const status = getByRole('status');

    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toBe(CATALOGS.en['primitive.loading']);
  });

  test('localizes the loading fallback with the locale prop', () => {
    const { getByRole } = render(() => <shared.PrimitiveStatusNote loading locale="ja" />);

    expect(getByRole('status').textContent).toBe(CATALOGS.ja['primitive.loading']);
  });

  test('prefers the explicit id and text without a spinner', () => {
    document.documentElement.lang = 'en';
    const { getByRole } = render(() => (
      <shared.PrimitiveStatusNote id="scan-note" text="Scanning theme files" />
    ));
    const status = getByRole('status');

    expect(status.id).toBe('scan-note');
    expect(status.textContent).toContain('Scanning theme files');
    expect(status.querySelector('svg')).toBeNull();
  });
});

describe('PrimitiveErrorNote', () => {
  test('renders role=alert with id, error icon, message and locked safety tokens', () => {
    const { getByRole } = render(() => (
      <shared.PrimitiveErrorNote id="import-error" message="Theme import failed" />
    ));
    const alert = getByRole('alert');

    expect(alert.id).toBe('import-error');
    expect(alert.textContent).toContain('Theme import failed');
    expect(alert.querySelector('svg')).toBeTruthy();
    const cls = alert.getAttribute('class') ?? '';
    expect(cls.includes('border-safety-error-border')).toBe(true);
    expect(cls.includes('text-safety-error-fg')).toBe(true);
  });
});

describe('clampFloatingPopover and universal input/popover classes', () => {
  test('clamps a right-overflowing popover inside the viewport and clipping ancestor bounds', () => {
    expect(shared.POPOVER_SURFACE_CLASS).toContain('backdrop-blur-glass-floating');
    expect(shared.UNIVERSAL_BARE_INPUT_CLASS).toContain('focus-visible:outline-none');

    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });

    const container = document.createElement('div');
    container.style.overflowX = 'hidden';
    container.style.overflowY = 'hidden';
    const panel = document.createElement('div');
    container.appendChild(panel);
    document.body.appendChild(container);

    container.getBoundingClientRect = () =>
      ({
        left: 400,
        top: 0,
        right: 800,
        bottom: 600,
        width: 400,
        height: 600,
        x: 400,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    panel.getBoundingClientRect = () =>
      ({
        left: 700,
        top: 40,
        right: 920,
        bottom: 340,
        width: 220,
        height: 300,
        x: 700,
        y: 40,
        toJSON: () => ({}),
      }) as DOMRect;

    try {
      shared.clampFloatingPopover(panel);
      expect(panel.style.transform).toBe('translateX(-128px)');
    } finally {
      container.remove();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight });
    }
  });
});
