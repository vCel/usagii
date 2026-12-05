import { describe, expect, test } from 'bun:test';
import {
  type AppearanceSettings,
  type AppearanceState,
  BUILTIN_THEMES,
  DEFAULT_APPEARANCE_SETTINGS,
  decodeMessage,
  encodeMessage,
  type Message,
  PROTOCOL_VERSION,
  type ThemeColorMap,
  type ThemeSnapshot,
} from '@usagii/shared';

const ENGINE_IPC_MODULE_PATH = '../src/lib/engine-ipc';

type InvokeFnLike = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

interface ThemeScanEntryLike {
  readonly id: string;
  readonly label: string;
  readonly sourceApp: 'vscode' | 'vscode-insiders' | 'cursor' | 'vscode-oss';
  readonly uiTheme: 'vs' | 'vs-dark' | 'hc-black' | 'hc-light';
  readonly themePath: string;
}

type ThemeImportRequestLike =
  | { readonly sourceApp: 'file'; readonly sourcePath: string }
  | { readonly sourceApp: ThemeScanEntryLike['sourceApp']; readonly discoveryId: string };

interface AppearanceIpcLike {
  getAppearance(): Promise<AppearanceState>;
  updateSettings(settings: AppearanceSettings): Promise<AppearanceState>;
  scanThemes(): Promise<readonly ThemeScanEntryLike[]>;
  importTheme(request: ThemeImportRequestLike): Promise<ThemeSnapshot>;
  deleteTheme(themeId: string): Promise<AppearanceState>;
}

interface EngineIpcModule {
  createEngineIpc(invoke: InvokeFnLike): Partial<AppearanceIpcLike>;
}

async function loadEngineIpc(): Promise<EngineIpcModule> {
  return (await import(ENGINE_IPC_MODULE_PATH)) as EngineIpcModule;
}

const THEME_ID = `import-${'a1b2c3d4'.repeat(8)}`;
const RAW_ENGINE_MESSAGE = 'raw engine detail C:\\Users\\demo\\secret-theme.json';

const SETTINGS: AppearanceSettings = {
  ...DEFAULT_APPEARANCE_SETTINGS,
  mode: 'dark',
  lightSlot: 'usagii-warm-light',
  darkSlot: THEME_ID,
  reduceMotion: 'on',
  highContrast: 'system',
  reduceTransparency: true,
};

const SNAPSHOT: ThemeSnapshot = {
  themeId: THEME_ID,
  label: 'One Dark',
  sourcePath: 'C:/Users/demo/.vscode/extensions/ext.one/themes/dark.json',
  sourceApp: 'vscode',
  digest: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  slotKind: 'dark',
  tokens: { ...BUILTIN_THEMES['usagii-dark'] } as ThemeColorMap,
  tokenColors: [{ scope: 'comment', settings: { foreground: '#A89F95', fontStyle: 'italic' } }],
  failingAaPairs: [],
};

const STATE: AppearanceState = { settings: SETTINGS, themes: [SNAPSHOT] };

const ENTRIES: readonly ThemeScanEntryLike[] = [
  {
    id: 'vscode:ext.one:dark',
    label: 'One Dark',
    sourceApp: 'vscode',
    uiTheme: 'vs-dark',
    themePath: 'C:/Users/demo/.vscode/extensions/ext.one/themes/dark.json',
  },
];

const FILE_REQUEST: ThemeImportRequestLike = {
  sourceApp: 'file',
  sourcePath: 'C:/Users/demo/Downloads/dark.json',
};
const DISCOVERY_REQUEST: ThemeImportRequestLike = {
  sourceApp: 'vscode',
  discoveryId: 'vscode:ext.one:dark',
};

type ReplyFactory = (id: string) => unknown;

function reply(type: Message['type'], payload: unknown): ReplyFactory {
  return (id) => encodeMessage({ v: PROTOCOL_VERSION, id, type, payload } as Message);
}

interface Recorded {
  readonly cmd: string;
  readonly args: Record<string, unknown> | undefined;
}

function makeInvoke(makeReply: (requestId: string) => unknown): {
  invoke: InvokeFnLike;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const invoke: InvokeFnLike = async (cmd, args) => {
    calls.push({ cmd, args });
    const requestId = decodeMessage(args?.rawJson).id;
    return makeReply(requestId);
  };
  return { invoke, calls };
}

function requestOf(calls: readonly Recorded[]): Message {
  expect(calls).toHaveLength(1);
  const call = calls[0] as Recorded;
  expect(call.cmd).toBe('engine_send');
  const rawJson = call.args?.rawJson;
  expect(typeof rawJson).toBe('string');
  const parsed = JSON.parse(rawJson as string) as Record<string, unknown>;
  expect(parsed.v).toBe(1);
  return decodeMessage(rawJson);
}

interface MethodCase {
  readonly name: string;
  readonly requestType: Message['type'];
  readonly requestPayload: unknown;
  readonly okType: Message['type'];
  readonly okPayload: unknown;
  readonly expected: unknown;
  readonly call: (ipc: Partial<AppearanceIpcLike>) => Promise<unknown>;
}

function method<K extends keyof AppearanceIpcLike>(
  ipc: Partial<AppearanceIpcLike>,
  name: K,
): AppearanceIpcLike[K] {
  const fn = ipc[name];
  if (typeof fn !== 'function') {
    throw new Error(`createEngineIpc().${name} is not implemented`);
  }
  return fn.bind(ipc) as AppearanceIpcLike[K];
}

const CASES: readonly MethodCase[] = [
  {
    name: 'getAppearance',
    requestType: 'appearance.state.get',
    requestPayload: {},
    okType: 'appearance.state',
    okPayload: STATE,
    expected: STATE,
    call: (ipc) => method(ipc, 'getAppearance')(),
  },
  {
    name: 'updateSettings',
    requestType: 'appearance.settings.update',
    requestPayload: { settings: SETTINGS },
    okType: 'appearance.state',
    okPayload: STATE,
    expected: STATE,
    call: (ipc) => method(ipc, 'updateSettings')(SETTINGS),
  },
  {
    name: 'scanThemes',
    requestType: 'theme.scan',
    requestPayload: {},
    okType: 'theme.scan.result',
    okPayload: { entries: ENTRIES },
    expected: ENTRIES,
    call: (ipc) => method(ipc, 'scanThemes')(),
  },
  {
    name: 'importTheme (file arm)',
    requestType: 'theme.import.file',
    requestPayload: FILE_REQUEST,
    okType: 'theme.import.result',
    okPayload: { theme: SNAPSHOT },
    expected: SNAPSHOT,
    call: (ipc) => method(ipc, 'importTheme')(FILE_REQUEST),
  },
  {
    name: 'importTheme (discovery arm)',
    requestType: 'theme.import.file',
    requestPayload: DISCOVERY_REQUEST,
    okType: 'theme.import.result',
    okPayload: { theme: SNAPSHOT },
    expected: SNAPSHOT,
    call: (ipc) => method(ipc, 'importTheme')(DISCOVERY_REQUEST),
  },
  {
    name: 'deleteTheme',
    requestType: 'theme.delete',
    requestPayload: { themeId: THEME_ID },
    okType: 'appearance.state',
    okPayload: { settings: SETTINGS, themes: [] },
    expected: { settings: SETTINGS, themes: [] },
    call: (ipc) => method(ipc, 'deleteTheme')(THEME_ID),
  },
];

type Outcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: unknown };

async function settle(run: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  }
}

function failureOf(outcome: Outcome): unknown {
  if (outcome.ok) {
    throw new Error(`expected rejection but resolved with ${JSON.stringify(outcome.value)}`);
  }
  return outcome.error;
}

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error
    ? (error as { code: unknown }).code
    : undefined;
}

const APPEARANCE_METHODS = [
  'getAppearance',
  'updateSettings',
  'scanThemes',
  'importTheme',
  'deleteTheme',
] as const;

// Fails red on the missing methods themselves so negative cases cannot pass vacuously.
function assertImplemented(ipc: Partial<AppearanceIpcLike>): void {
  for (const name of APPEARANCE_METHODS) {
    expect(typeof ipc[name]).toBe('function');
  }
}

async function runCase(testCase: MethodCase, makeReply: (id: string) => unknown) {
  const { createEngineIpc } = await loadEngineIpc();
  const { invoke, calls } = makeInvoke(makeReply);
  const ipc = createEngineIpc(invoke);
  assertImplemented(ipc);
  const outcome = await settle(() => testCase.call(ipc));
  return { outcome, calls };
}

describe('appearance IPC requests and typed replies over engine_send (S4.5)', () => {
  for (const testCase of CASES) {
    test(`${testCase.name}: valid v1 request, id-correlated reply, typed result`, async () => {
      const { outcome, calls } = await runCase(testCase, (id) =>
        reply(testCase.okType, testCase.okPayload)(id),
      );

      const request = requestOf(calls);
      expect(request.type).toBe(testCase.requestType);
      expect(request.payload).toEqual(testCase.requestPayload as never);
      expect(request.id.length).toBeGreaterThan(0);
      expect(outcome.ok).toBe(true);
      expect(outcome.ok && outcome.value).toEqual(testCase.expected);
    });

    test(`${testCase.name}: wrong protocol version yields unsupported_version`, async () => {
      const { outcome } = await runCase(testCase, (id) =>
        JSON.stringify({ v: 99, id, type: testCase.okType, payload: testCase.okPayload }),
      );
      expect(codeOf(failureOf(outcome))).toBe('unsupported_version');
    });

    test(`${testCase.name}: malformed JSON never becomes state`, async () => {
      const { outcome } = await runCase(testCase, () => '{not-json');
      expect(codeOf(failureOf(outcome))).toBe('malformed');
    });

    test(`${testCase.name}: wrong-type reply never becomes state`, async () => {
      const { outcome } = await runCase(testCase, (id) =>
        reply('engine.status', { state: 'running', activeStreams: 0 })(id),
      );
      failureOf(outcome);
    });

    test(`${testCase.name}: wrong-id reply never becomes state`, async () => {
      const { outcome } = await runCase(testCase, () =>
        reply(testCase.okType, testCase.okPayload)('some-other-request-id'),
      );
      failureOf(outcome);
    });

    test(`${testCase.name}: engine error frame keeps the code, drops the raw message`, async () => {
      const { outcome } = await runCase(testCase, (id) =>
        reply('error', { code: 'invalid_root', message: RAW_ENGINE_MESSAGE })(id),
      );
      const error = failureOf(outcome);
      expect(codeOf(error)).toBe('invalid_root');
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(RAW_ENGINE_MESSAGE);
      expect(String(error)).not.toContain('secret-theme.json');
    });
  }

  test('a structurally valid but wrong-shaped reply for the right type never becomes state', async () => {
    const { createEngineIpc } = await loadEngineIpc();
    const { invoke } = makeInvoke((id) =>
      JSON.stringify({ v: 1, id, type: 'appearance.state', payload: { settings: SETTINGS } }),
    );
    const ipc = createEngineIpc(invoke);
    assertImplemented(ipc);
    const outcome = await settle(() => method(ipc, 'getAppearance')());
    failureOf(outcome);
  });
});

describe('appearance IPC rejects invalid requests before invoking (S4.5)', () => {
  const invalidCalls: ReadonlyArray<{
    readonly name: string;
    readonly call: (ipc: Partial<AppearanceIpcLike>) => Promise<unknown>;
  }> = [
    {
      name: 'updateSettings with an unknown mode',
      call: (ipc) =>
        method(
          ipc,
          'updateSettings',
        )({ ...SETTINGS, mode: 'sepia' } as unknown as AppearanceSettings),
    },
    {
      name: 'updateSettings with a smuggled extra key',
      call: (ipc) =>
        method(
          ipc,
          'updateSettings',
        )({ ...SETTINGS, apiKey: 'x' } as unknown as AppearanceSettings),
    },
    {
      name: 'deleteTheme with a non-imported id',
      call: (ipc) => method(ipc, 'deleteTheme')('usagii-dark'),
    },
    {
      name: 'importTheme with an empty file path',
      call: (ipc) => method(ipc, 'importTheme')({ sourceApp: 'file', sourcePath: '' }),
    },
    {
      name: 'importTheme mixing both arms',
      call: (ipc) =>
        method(
          ipc,
          'importTheme',
        )({
          sourceApp: 'file',
          sourcePath: 'C:/a.json',
          discoveryId: 'x',
        } as unknown as ThemeImportRequestLike),
    },
  ];

  for (const { name, call } of invalidCalls) {
    test(`${name} fails without calling invoke`, async () => {
      const { createEngineIpc } = await loadEngineIpc();
      const { invoke, calls } = makeInvoke(() => {
        throw new Error('invoke must not be reached');
      });
      const ipc = createEngineIpc(invoke);
      assertImplemented(ipc);
      const outcome = await settle(() => call(ipc));
      failureOf(outcome);
      expect(calls).toHaveLength(0);
    });
  }
});
