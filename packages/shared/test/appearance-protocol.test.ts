import { describe, expect, test } from 'bun:test';
import {
  BUILTIN_THEMES,
  COLOR_TOKEN_VARS,
  decodeMessage,
  encodeMessage,
  type FailingContrastPair,
  MESSAGE_TYPES,
  ProtocolError,
  type ThemeColorMap,
  type ThemeSlotKind,
} from '../src/index';
import { DURABLE_MESSAGE_TYPES } from '../src/turn-protocol';

const APPEARANCE_MESSAGE_TYPES = [
  'appearance.state.get',
  'appearance.state',
  'appearance.settings.update',
  'theme.scan',
  'theme.scan.result',
  'theme.import.file',
  'theme.import.result',
  'theme.delete',
] as const;

const VALID_DIGEST = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const VALID_THEME_ID = `import-${'a1b2c3d4'.repeat(8)}`;

const DEFAULT_SETTINGS = {
  mode: 'system',
  lightSlot: 'usagii-warm-light',
  darkSlot: 'usagii-dark',
  reduceMotion: 'system',
  highContrast: 'system',
  reduceTransparency: false,
} as const;

const DARK_PALETTE: ThemeColorMap = { ...BUILTIN_THEMES['usagii-dark'] };

const SAMPLE_FAILING_PAIR: FailingContrastPair = {
  pairId: 'fg-muted-on-bg-surface',
  fgVar: '--ura-fg-muted',
  bgVar: '--ura-bg-surface',
  ratio: 3.12,
  requiredRatio: 4.5,
};

function makeSnapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const slotKind: ThemeSlotKind = 'dark';
  return {
    themeId: VALID_THEME_ID,
    label: 'One Dark',
    sourcePath: 'C:/Users/demo/.vscode/extensions/ext.one/themes/dark.json',
    sourceApp: 'vscode',
    digest: VALID_DIGEST,
    slotKind,
    tokens: { ...DARK_PALETTE },
    tokenColors: [
      {
        name: 'Comment',
        scope: 'comment',
        settings: { foreground: '#A89F95', fontStyle: 'italic' },
      },
      {
        scope: ['keyword', 'storage.type'],
        settings: { foreground: '#F08A6C', fontStyle: '' },
      },
    ],
    failingAaPairs: [SAMPLE_FAILING_PAIR],
    ...overrides,
  };
}

function outcome(raw: unknown): string {
  try {
    decodeMessage(raw);
    return 'ok';
  } catch (err) {
    if (err instanceof ProtocolError) {
      return err.code;
    }
    throw err;
  }
}

function expectRoundTrip(raw: unknown): void {
  const decoded = decodeMessage(raw);
  const encoded = encodeMessage(decoded);
  expect(decodeMessage(encoded)).toEqual(decoded);
}

describe('appearance and theme protocol v1', () => {
  test('MESSAGE_TYPES includes all appearance, durable, M3 ACP, M4, M6, M7, M8, M9, M10, M11 browser tab, context, optional tools, GenUI, and subagent frames (241 total, incl. GenUI MCP bridge, rewind, and project settings frames)', () => {
    expect(MESSAGE_TYPES.length).toBe(241);
    for (const typeName of APPEARANCE_MESSAGE_TYPES) {
      expect<readonly string[]>(MESSAGE_TYPES).toContain(typeName);
    }
    for (const durableType of DURABLE_MESSAGE_TYPES) {
      expect<readonly string[]>(MESSAGE_TYPES).toContain(durableType);
    }
  });

  test('round-trips every new v1 frame including nonempty state and full snapshot', () => {
    const validFrames: unknown[] = [
      { v: 1, id: 'a1', type: 'appearance.state.get', payload: {} },
      {
        v: 1,
        id: 'a2',
        type: 'appearance.state',
        payload: {
          settings: { ...DEFAULT_SETTINGS },
          themes: [makeSnapshot()],
        },
      },
      {
        v: 1,
        id: 'a3',
        type: 'appearance.settings.update',
        payload: {
          settings: {
            mode: 'dark',
            lightSlot: 'usagii-warm-light',
            darkSlot: VALID_THEME_ID,
            reduceMotion: 'on',
            highContrast: 'on',
            reduceTransparency: true,
          },
        },
      },
      { v: 1, id: 'a4', type: 'theme.scan', payload: {} },
      {
        v: 1,
        id: 'a5',
        type: 'theme.scan.result',
        payload: {
          entries: [
            {
              id: 'vscode:ext.one:light',
              label: 'One Light',
              sourceApp: 'vscode',
              uiTheme: 'vs',
              themePath: 'C:/Users/demo/.vscode/extensions/ext.one/themes/light.json',
            },
            {
              id: 'vscode-insiders:ext.two:dark',
              label: 'Two Dark',
              sourceApp: 'vscode-insiders',
              uiTheme: 'vs-dark',
              themePath: 'C:/Users/demo/.vscode-insiders/extensions/ext.two/themes/dark.json',
            },
            {
              id: 'cursor:ext.three:hc-dark',
              label: 'HC Dark',
              sourceApp: 'cursor',
              uiTheme: 'hc-black',
              themePath: 'C:/Users/demo/.cursor/extensions/ext.three/themes/hc-dark.json',
            },
            {
              id: 'vscode-oss:ext.four:hc-light',
              label: 'HC Light',
              sourceApp: 'vscode-oss',
              uiTheme: 'hc-light',
              themePath: 'C:/Users/demo/.vscode-oss/extensions/ext.four/themes/hc-light.json',
            },
          ],
        },
      },
      {
        v: 1,
        id: 'a6',
        type: 'theme.import.file',
        payload: { sourceApp: 'file', sourcePath: 'C:/themes/custom.jsonc' },
      },
      {
        v: 1,
        id: 'a7',
        type: 'theme.import.file',
        payload: { sourceApp: 'cursor', discoveryId: 'cursor:ext.three:hc-dark' },
      },
      {
        v: 1,
        id: 'a8',
        type: 'theme.import.result',
        payload: { theme: makeSnapshot({ failingAaPairs: [] }) },
      },
      {
        v: 1,
        id: 'a9',
        type: 'theme.delete',
        payload: { themeId: VALID_THEME_ID },
      },
    ];

    for (const frame of validFrames) {
      expectRoundTrip(frame);
    }
  });

  test('future protocol version rejects before checking malformed appearance payloads', () => {
    expect(
      outcome({
        v: 2,
        id: 'v2-bad-obj',
        type: 'appearance.settings.update',
        payload: { settings: 'not-an-object' },
      }),
    ).toBe('unsupported_version');

    expect(
      outcome({
        v: 2,
        id: 'v2-bad-prim',
        type: 'theme.import.result',
        payload: 123,
      }),
    ).toBe('unsupported_version');
  });

  test('rejects invalid appearance settings payloads', () => {
    const missingSetting = {
      v: 1,
      id: 'bad-s1',
      type: 'appearance.settings.update',
      payload: {
        settings: {
          mode: 'dark',
          lightSlot: 'usagii-warm-light',
          darkSlot: 'usagii-dark',
          reduceMotion: 'system',
          highContrast: 'system',
        },
      },
    };
    expect(outcome(missingSetting)).toBe('malformed');

    const wrongModeEnum = {
      v: 1,
      id: 'bad-s2',
      type: 'appearance.settings.update',
      payload: { settings: { ...DEFAULT_SETTINGS, mode: 'sepia' } },
    };
    expect(outcome(wrongModeEnum)).toBe('malformed');

    const wrongMotionEnum = {
      v: 1,
      id: 'bad-s3',
      type: 'appearance.settings.update',
      payload: { settings: { ...DEFAULT_SETTINGS, reduceMotion: 'off' } },
    };
    expect(outcome(wrongMotionEnum)).toBe('malformed');

    const extraNestedField = {
      v: 1,
      id: 'bad-s4',
      type: 'appearance.settings.update',
      payload: { settings: { ...DEFAULT_SETTINGS, extra: true } },
    };
    expect(outcome(extraNestedField)).toBe('malformed');
  });

  test('rejects t-dark-1 as an imported theme ID and as a slot value', () => {
    expect(
      outcome({
        v: 1,
        id: 'bad-theme-id',
        type: 'theme.import.result',
        payload: { theme: makeSnapshot({ themeId: 't-dark-1' }) },
      }),
    ).toBe('malformed');
    expect(
      outcome({
        v: 1,
        id: 'bad-slot-id',
        type: 'appearance.settings.update',
        payload: { settings: { ...DEFAULT_SETTINGS, darkSlot: 't-dark-1' } },
      }),
    ).toBe('malformed');
  });

  test('rejects extra fields on empty-object commands and mismatched theme.import.file unions', () => {
    expect(
      outcome({ v: 1, id: 'bad-e1', type: 'appearance.state.get', payload: { extra: 1 } }),
    ).toBe('malformed');
    expect(outcome({ v: 1, id: 'bad-e2', type: 'theme.scan', payload: { extra: 1 } })).toBe(
      'malformed',
    );
    expect(
      outcome({
        v: 1,
        id: 'bad-i1',
        type: 'theme.import.file',
        payload: { sourceApp: 'file', discoveryId: 'vscode:ext.one:dark' },
      }),
    ).toBe('malformed');
    expect(
      outcome({
        v: 1,
        id: 'bad-i2',
        type: 'theme.import.file',
        payload: { sourceApp: 'vscode', sourcePath: 'C:/themes/custom.jsonc' },
      }),
    ).toBe('malformed');
    expect(
      outcome({
        v: 1,
        id: 'bad-i3',
        type: 'theme.import.file',
        payload: {
          sourceApp: 'file',
          sourcePath: 'C:/themes/custom.jsonc',
          discoveryId: 'vscode:ext.one:dark',
        },
      }),
    ).toBe('malformed');
    expect(outcome({ v: 1, id: 'bad-d1', type: 'theme.delete', payload: { themeId: '' } })).toBe(
      'malformed',
    );
  });

  test('rejects invalid ThemeSnapshot fields, tokens, colors, digests and contrast pairs', () => {
    const unknownTokenMap: Record<string, string> = {
      ...DARK_PALETTE,
      '--ura-unknown-token': '#FFFFFF',
    };
    expect(
      outcome({
        v: 1,
        id: 'bad-t1',
        type: 'theme.import.result',
        payload: { theme: makeSnapshot({ tokens: unknownTokenMap }) },
      }),
    ).toBe('malformed');

    const invalidColorMap: Record<string, string> = {
      ...DARK_PALETTE,
      '--ura-bg-canvas': 'rgb(20, 19, 18)',
    };
    expect(
      outcome({
        v: 1,
        id: 'bad-t2',
        type: 'theme.import.result',
        payload: { theme: makeSnapshot({ tokens: invalidColorMap }) },
      }),
    ).toBe('malformed');

    const missingTokenMap: Record<string, string> = { ...DARK_PALETTE };
    const omittedVar = COLOR_TOKEN_VARS[COLOR_TOKEN_VARS.length - 1];
    if (omittedVar) {
      delete missingTokenMap[omittedVar];
    }
    expect(
      outcome({
        v: 1,
        id: 'bad-t3',
        type: 'theme.import.result',
        payload: { theme: makeSnapshot({ tokens: missingTokenMap }) },
      }),
    ).toBe('malformed');

    expect(
      outcome({
        v: 1,
        id: 'bad-t4',
        type: 'theme.import.result',
        payload: { theme: makeSnapshot({ digest: VALID_DIGEST.toUpperCase() }) },
      }),
    ).toBe('malformed');

    expect(
      outcome({
        v: 1,
        id: 'bad-t5',
        type: 'theme.import.result',
        payload: { theme: makeSnapshot({ digest: 'not-a-sha256' }) },
      }),
    ).toBe('malformed');

    expect(
      outcome({
        v: 1,
        id: 'bad-t6',
        type: 'theme.import.result',
        payload: {
          theme: makeSnapshot({
            tokenColors: [{ scope: 'comment', settings: { foreground: 'not-hex' } }],
          }),
        },
      }),
    ).toBe('malformed');

    expect(
      outcome({
        v: 1,
        id: 'bad-t7',
        type: 'theme.import.result',
        payload: {
          theme: makeSnapshot({
            tokenColors: [{ scope: 'comment', settings: { fontStyle: 'italic', extra: 1 } }],
          }),
        },
      }),
    ).toBe('malformed');

    expect(
      outcome({
        v: 1,
        id: 'bad-t8',
        type: 'theme.import.result',
        payload: {
          theme: makeSnapshot({
            failingAaPairs: [{ ...SAMPLE_FAILING_PAIR, extra: true }],
          }),
        },
      }),
    ).toBe('malformed');

    expect(
      outcome({
        v: 1,
        id: 'bad-t9',
        type: 'theme.import.result',
        payload: { theme: makeSnapshot({ extraSnapshotField: true }) },
      }),
    ).toBe('malformed');
  });
});
