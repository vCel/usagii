import { describe, expect, test } from 'bun:test';
import { createI18n, resolveLocale, translate } from '../src/i18n/catalog';
import { EN_CATALOG } from '../src/i18n/locales/en';
import { JA_CATALOG } from '../src/i18n/locales/ja';
import { ZH_HANS_CATALOG } from '../src/i18n/locales/zh-Hans';
import { ZH_HANT_CATALOG } from '../src/i18n/locales/zh-Hant';
import type { CatalogKey } from '../src/i18n/types';

const PREVIEW_ERROR_MODULE = '../src/i18n/preview-error';

const REQUIRED_PREVIEW_KEYS = [
  'preview.title',
  'preview.url.label',
  'preview.url.placeholder',
  'preview.url.open',
  'preview.status.isolated',
  'preview.status.blocked',
  'preview.status.independentChromium',
  'preview.status.emulatedNotRealDevice',
  'preview.status.mixedDpi',
  'preview.device.label',
  'preview.device.rotate',
  'preview.device.touch',
  'preview.device.width',
  'preview.device.height',
  'preview.device.scale',
  'preview.device.applyFailed',
  'preview.device.fitPane',
  'preview.device.schemeAuto',
  'preview.device.groupResponsive',
  'preview.device.groupPhones',
  'preview.device.groupTablets',
  'preview.device.groupDesktop',
  'preview.preset.responsive',
  'preview.preset.custom',
  'preview.preset.iphoneSe',
  'preview.preset.iphone14ProMax',
  'preview.preset.ipadMini',
  'preview.preset.ipadPro',
  'preview.preset.laptop',
  'preview.preset.desktop1280',
  'preview.preset.tabletIpad',
  'preview.preset.mobileIphone',
  'preview.preset.androidPixel',
  'preview.freeze.start',
  'preview.freeze.resume',
  'preview.tools.label',
  'preview.tools.box',
  'preview.tools.freehand',
  'preview.tools.arrow',
  'preview.tools.text',
  'preview.overlay.label',
  'preview.overlay.instructions',
  'preview.overlay.keyboardStart',
  'preview.overlay.keyboardCommit',
  'preview.overlay.keyboardCancel',
  'preview.overlay.clear',
  'preview.overlay.defaultTextLabel',
  'preview.note.label',
  'preview.note.placeholder',
  'preview.send.review',
  'preview.inspector.open',
  'preview.inspector.title',
  'preview.inspector.description',
  'preview.dialog.title',
  'preview.dialog.description',
  'preview.dialog.region',
  'preview.dialog.shapeCount',
  'preview.dialog.frameHash',
  'preview.dialog.noteLabel',
  'preview.dialog.noAutoForward',
  'preview.dialog.cancel',
  'preview.dialog.confirm',
  'preview.focus.enterPreview',
  'preview.focus.returnToShell',
  'preview.streaming.label',
  'preview.announce.frozen',
  'preview.announce.unfrozen',
  'preview.announce.placementStarted',
  'preview.announce.shapeCommitted',
  'preview.announce.placementCancelled',
  'preview.announce.sent',
  'preview.announce.navigated',
  'preview.announce.nativeHidden',
  'preview.error.isolationBlocked',
  'preview.error.alreadyAttached',
  'preview.error.forbiddenTarget',
  'preview.error.unauthorizedPeer',
  'preview.error.staleNavigation',
  'preview.error.portCollision',
  'preview.error.unpinnedBaseline',
  'preview.error.unredactedExportForbidden',
  'preview.error.invalidUrl',
  'preview.error.notFrozen',
  'preview.error.browserCrashLoop',
  'preview.error.operationFailed',
] as const;

function placeholdersOf(template: string): string[] {
  return [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1] ?? '').sort();
}

describe('S5.17 four-locale M5 preview catalog and code-only errors (RED until S5.20)', () => {
  test('all four locales define every required preview key with identical placeholders', () => {
    const catalogs = [
      ['en', EN_CATALOG],
      ['zh-Hans', ZH_HANS_CATALOG],
      ['zh-Hant', ZH_HANT_CATALOG],
      ['ja', JA_CATALOG],
    ] as const;

    const enMap = EN_CATALOG as Readonly<Record<string, string>>;
    for (const key of REQUIRED_PREVIEW_KEYS) {
      expect(typeof enMap[key]).toBe('string');
      expect((enMap[key] ?? '').trim().length).toBeGreaterThan(0);
    }

    for (const [locale, catalog] of catalogs) {
      const map = catalog as Readonly<Record<string, string>>;
      for (const key of REQUIRED_PREVIEW_KEYS) {
        const value = map[key];
        expect(typeof value).toBe('string');
        expect((value ?? '').trim().length).toBeGreaterThan(0);
        expect(placeholdersOf(value ?? ''), `${locale}:${key}`).toEqual(
          placeholdersOf(enMap[key] ?? ''),
        );
      }
    }
  });

  test('resolveLocale and translate fall back to English cleanly and format numbers via Intl', () => {
    expect(resolveLocale('fr-FR')).toBe('en');
    const i18n = createI18n('ja');
    expect(i18n.setLocale('fr-FR')).toBe('en');
    expect(i18n.locale()).toBe('en');
    const title = translate('en', 'preview.title' as CatalogKey);
    expect(title).toBe((EN_CATALOG as Readonly<Record<string, string>>)['preview.title'] ?? '');
    const countFormatted = translate('en', 'preview.dialog.shapeCount' as CatalogKey, {
      count: 1280,
    });
    expect(countFormatted).toContain(new Intl.NumberFormat('en').format(1280));
  });

  test('previewErrorKey maps known codes safely and never echoes raw paths or secrets', async () => {
    const { previewErrorKey } = (await import(PREVIEW_ERROR_MODULE)) as {
      previewErrorKey: (code: string) => CatalogKey;
    };

    const cases: ReadonlyArray<readonly [string, string]> = [
      ['isolation_blocked', 'preview.error.isolationBlocked'],
      ['already_attached', 'preview.error.alreadyAttached'],
      ['forbidden_target', 'preview.error.forbiddenTarget'],
      ['unauthorized_peer', 'preview.error.unauthorizedPeer'],
      ['stale_navigation', 'preview.error.staleNavigation'],
      ['port_collision', 'preview.error.portCollision'],
      ['unpinned_baseline', 'preview.error.unpinnedBaseline'],
      ['unredacted_export_forbidden', 'preview.error.unredactedExportForbidden'],
      ['invalid_url', 'preview.error.invalidUrl'],
      ['not_frozen', 'preview.error.notFrozen'],
      ['browser_crash_loop', 'preview.error.browserCrashLoop'],
    ];

    for (const [code, expectedKey] of cases) {
      expect(previewErrorKey(code)).toBe(expectedKey as CatalogKey);
    }

    const i18n = createI18n('en');
    const leakedSecret = 'Bearer sk-secret-99999 C:\\Users\\demo\\secret.json';
    const mappedKey = previewErrorKey(leakedSecret);
    expect(mappedKey).toBe('preview.error.operationFailed' as CatalogKey);
    const rendered = i18n.t(mappedKey);
    expect(rendered).not.toContain('sk-secret');
    expect(rendered).not.toContain('C:\\Users');
  });
});
