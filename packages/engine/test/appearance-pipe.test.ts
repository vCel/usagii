import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import {
  type AppearanceSettings,
  type AppearanceState,
  BUILTIN_THEMES,
  COLOR_TOKEN_VARS,
  DEFAULT_APPEARANCE_SETTINGS,
  decodeMessage,
  encodeMessage,
  LOCKED_SAFETY_TOKENS,
  type Message,
  PROTOCOL_VERSION,
  type ThemeSnapshot,
} from '@usagii/shared';
import { EnginePipeServer, type EnginePipeServerOptions } from '../src/pipe-server';
import {
  type DiscoveredThemeEntry,
  type ParsedVsCodeTheme,
  type ParseThemeOptions,
  type ScanThemesOptions,
  ThemeParseError,
} from '../src/theme';

const APPEARANCE_SERVICE_MODULE = '../src/theme/appearance-service';

interface AppearanceStorePort {
  getState: () => AppearanceState | Promise<AppearanceState>;
  updateSettings: (settings: AppearanceSettings) => AppearanceState | Promise<AppearanceState>;
  putTheme: (theme: ThemeSnapshot) => ThemeSnapshot | Promise<ThemeSnapshot>;
  deleteTheme: (themeId: string) => AppearanceState | Promise<AppearanceState>;
}

type ParseThemeFn = (entryPath: string, options?: ParseThemeOptions) => ParsedVsCodeTheme;
type ScanThemesFn = (options?: ScanThemesOptions) => DiscoveredThemeEntry[];

interface AppearanceServicePort {
  getState: () => Promise<AppearanceState>;
  updateSettings: (settings: AppearanceSettings) => Promise<AppearanceState>;
  scanThemes: () => Promise<readonly unknown[]>;
  importTheme: (request: unknown) => Promise<ThemeSnapshot>;
  deleteTheme: (themeId: string) => Promise<AppearanceState>;
}

interface AppearanceServiceModule {
  readonly createAppearanceService: (deps: {
    readonly store: AppearanceStorePort;
    readonly parse?: ParseThemeFn;
    readonly scan?: ScanThemesFn;
  }) => AppearanceServicePort;
}

interface AppearancePipeServerOptions extends EnginePipeServerOptions {
  readonly appearance?: AppearanceServicePort;
}

interface PipeClient {
  send: (line: string) => void;
  sendMessage: (msg: Message) => void;
  nextMessage: (timeoutMs?: number) => Promise<Message>;
  close: () => Promise<void>;
}

interface StoreSpy extends AppearanceStorePort {
  readonly calls: string[];
  writeCount: () => number;
}

interface ParseCall {
  readonly entryPath: string;
  readonly options?: ParseThemeOptions;
}

function uniquePipeName(): string {
  return `\\\\.\\pipe\\usagii-appearance-test-${randomUUID()}`;
}

async function loadAppearanceServiceFactory(): Promise<
  AppearanceServiceModule['createAppearanceService']
> {
  const mod = (await import(APPEARANCE_SERVICE_MODULE)) as Partial<AppearanceServiceModule>;
  if (typeof mod.createAppearanceService !== 'function') {
    throw new Error('createAppearanceService export is missing');
  }
  return mod.createAppearanceService;
}

function createInMemoryStoreSpy(): StoreSpy {
  let settings: AppearanceSettings = { ...DEFAULT_APPEARANCE_SETTINGS };
  const themes = new Map<string, ThemeSnapshot>();
  const calls: string[] = [];

  const snapshotState = (): AppearanceState => ({
    settings: { ...settings },
    themes: [...themes.values()],
  });

  return {
    calls,
    writeCount(): number {
      return calls.filter(
        (name) => name === 'putTheme' || name === 'updateSettings' || name === 'deleteTheme',
      ).length;
    },
    getState(): Promise<AppearanceState> {
      calls.push('getState');
      return Promise.resolve(snapshotState());
    },
    updateSettings(next: AppearanceSettings): Promise<AppearanceState> {
      calls.push('updateSettings');
      settings = { ...next };
      return Promise.resolve(snapshotState());
    },
    putTheme(theme: ThemeSnapshot): Promise<ThemeSnapshot> {
      calls.push('putTheme');
      themes.set(theme.themeId, theme);
      return Promise.resolve(theme);
    },
    deleteTheme(themeId: string): Promise<AppearanceState> {
      calls.push('deleteTheme');
      themes.delete(themeId);
      if (settings.lightSlot === themeId) {
        settings = { ...settings, lightSlot: 'usagii-warm-light' };
      }
      if (settings.darkSlot === themeId) {
        settings = { ...settings, darkSlot: 'usagii-dark' };
      }
      return Promise.resolve(snapshotState());
    },
  };
}

function createDiscoveredFixtureEntries(): DiscoveredThemeEntry[] {
  return [
    {
      id: 'vscode:acme.aurora-1.0.0:themes/aurora-dark.jsonc',
      label: 'Aurora Dark',
      uiTheme: 'vs-dark',
      sourceApp: 'vscode',
      extensionId: 'acme.aurora',
      extensionDir: 'C:\\synthetic-editors\\.vscode\\extensions\\acme.aurora-1.0.0',
      themePath:
        'C:\\synthetic-editors\\.vscode\\extensions\\acme.aurora-1.0.0\\themes\\aurora-dark.jsonc',
    },
    {
      id: 'vscode-insiders:acme.night-1.0.0:themes/night.json',
      label: 'Insiders Night',
      uiTheme: 'vs-dark',
      sourceApp: 'vscode-insiders',
      extensionId: 'acme.night',
      extensionDir: 'C:\\synthetic-editors\\.vscode-insiders\\extensions\\acme.night-1.0.0',
      themePath:
        'C:\\synthetic-editors\\.vscode-insiders\\extensions\\acme.night-1.0.0\\themes\\night.json',
    },
    {
      id: 'cursor:acme.day-1.0.0:themes/day.json',
      label: 'Cursor Day',
      uiTheme: 'vs',
      sourceApp: 'cursor',
      extensionId: 'acme.day',
      extensionDir: 'C:\\synthetic-editors\\.cursor\\extensions\\acme.day-1.0.0',
      themePath: 'C:\\synthetic-editors\\.cursor\\extensions\\acme.day-1.0.0\\themes\\day.json',
    },
    {
      id: 'vscode-oss:acme.hc-1.0.0:themes/hc.json',
      label: 'OSS Contrast',
      uiTheme: 'hc-black',
      sourceApp: 'vscode-oss',
      extensionId: 'acme.hc',
      extensionDir: 'C:\\synthetic-editors\\.vscode-oss\\extensions\\acme.hc-1.0.0',
      themePath: 'C:\\synthetic-editors\\.vscode-oss\\extensions\\acme.hc-1.0.0\\themes\\hc.json',
    },
  ];
}

function createSyntheticDarkParsedTheme(overrides?: {
  readonly colors?: Readonly<Record<string, string>>;
  readonly tokenColors?: ParsedVsCodeTheme['tokenColors'];
}): ParsedVsCodeTheme {
  return {
    name: 'Aurora Dark Parsed',
    uiTheme: 'vs-dark',
    colors: overrides?.colors ?? {
      'editor.background': '#1e1e1e',
      // Intentionally matches editor.background so WCAG AA contrast evaluation reports failures.
      'editor.foreground': '#1e1e1e',
      'sideBar.background': '#252526',
      'editorWarning.foreground': '#112233',
      'editorError.foreground': '#445566',
      focusBorder: '#778899',
    },
    tokenColors: overrides?.tokenColors ?? [
      {
        name: 'Keywords',
        scope: 'keyword.control',
        settings: { foreground: '#C586C0', fontStyle: 'bold' },
      },
    ],
    includedFiles: [],
  };
}

async function connectPipe(pipeName: string): Promise<PipeClient> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection(pipeName);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });

  const queue: Message[] = [];
  const waiters: Array<{ resolve: (msg: Message) => void; reject: (err: Error) => void }> = [];
  let buffer = '';

  const failWaiters = (err: Error) => {
    while (waiters.length > 0) {
      const waiter = waiters.shift();
      waiter?.reject(err);
    }
  };

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line.length > 0) {
        try {
          const msg = decodeMessage(line);
          const waiter = waiters.shift();
          if (waiter) waiter.resolve(msg);
          else queue.push(msg);
        } catch (err) {
          failWaiters(err instanceof Error ? err : new Error(String(err)));
        }
      }
      idx = buffer.indexOf('\n');
    }
  });

  socket.on('error', (err) => failWaiters(err));
  socket.on('close', () => failWaiters(new Error('pipe closed before response arrived')));

  return {
    send(line: string) {
      socket.write(`${line}\n`);
    },
    sendMessage(msg: Message) {
      socket.write(`${encodeMessage(msg)}\n`);
    },
    nextMessage(timeoutMs = 5000): Promise<Message> {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`timed out waiting for pipe message (${timeoutMs}ms)`)),
          timeoutMs,
        );
        waiters.push({
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });
      });
    },
    close() {
      if (socket.destroyed || socket.closed) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        socket.once('close', () => resolve());
        socket.end();
      });
    },
  };
}

describe('EnginePipeServer appearance service routing (R6, R14, R15, R16, R18)', () => {
  const servers: EnginePipeServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await srv.close();
    }
  });

  async function startAppearanceServer(deps: {
    readonly store: StoreSpy;
    readonly parse: ParseThemeFn;
    readonly scan: ScanThemesFn;
  }): Promise<string> {
    const createAppearanceService = await loadAppearanceServiceFactory();
    const service = createAppearanceService(deps);
    const pipeName = uniquePipeName();
    const options: AppearancePipeServerOptions = {
      pipeName,
      appearance: service,
    };
    const server = new EnginePipeServer(options);
    servers.push(server);
    await server.listen();
    return pipeName;
  }

  test('routes get, scan, discovered import, update, refresh digest normalization, and delete', async () => {
    const store = createInMemoryStoreSpy();
    const discovered = createDiscoveredFixtureEntries();
    const primaryEntry = discovered[0];
    expect(primaryEntry).toBeDefined();
    if (!primaryEntry) return;

    const parseCalls: ParseCall[] = [];
    let currentParsed = createSyntheticDarkParsedTheme();

    const pipeName = await startAppearanceServer({
      store,
      scan: () => discovered,
      parse: (entryPath, options) => {
        parseCalls.push({ entryPath, options });
        return currentParsed;
      },
    });

    const client = await connectPipe(pipeName);
    try {
      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-get-default',
        type: 'appearance.state.get',
        payload: {},
      });
      const initialState = await client.nextMessage();
      expect(initialState.type).toBe('appearance.state');
      if (initialState.type !== 'appearance.state') return;
      expect(initialState.id).toBe('req-get-default');
      expect(initialState.payload.settings).toEqual(DEFAULT_APPEARANCE_SETTINGS);
      expect(initialState.payload.themes).toEqual([]);

      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-scan-all',
        type: 'theme.scan',
        payload: {},
      });
      const scanResult = await client.nextMessage();
      expect(scanResult.type).toBe('theme.scan.result');
      if (scanResult.type !== 'theme.scan.result') return;
      expect(scanResult.id).toBe('req-scan-all');
      expect(scanResult.payload.entries.map((entry) => entry.sourceApp).sort()).toEqual([
        'cursor',
        'vscode',
        'vscode-insiders',
        'vscode-oss',
      ]);

      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-import-discovered',
        type: 'theme.import.file',
        payload: {
          sourceApp: 'vscode',
          discoveryId: primaryEntry.id,
        },
      });
      const importedMsg = await client.nextMessage();
      expect(importedMsg.type).toBe('theme.import.result');
      if (importedMsg.type !== 'theme.import.result') return;
      expect(importedMsg.id).toBe('req-import-discovered');

      expect(parseCalls).toHaveLength(1);
      expect(parseCalls[0]?.entryPath).toBe(primaryEntry.themePath);
      expect(parseCalls[0]?.options?.allowedRootDir).toBe(primaryEntry.extensionDir);
      expect(parseCalls[0]?.options?.fallbackUiTheme).toBe(primaryEntry.uiTheme);

      const imported = importedMsg.payload.theme;
      expect(imported.themeId).toMatch(/^import-[0-9a-f]{64}$/);
      expect(imported.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(imported.label).toBe(primaryEntry.label);
      expect(imported.sourceApp).toBe('vscode');
      expect(imported.sourcePath).toBe(primaryEntry.themePath);
      expect(imported.slotKind).toBe('dark');
      expect(Object.keys(imported.tokens).sort()).toEqual([...COLOR_TOKEN_VARS].sort());
      for (const safetyVar of LOCKED_SAFETY_TOKENS) {
        expect(imported.tokens[safetyVar]).toBe(BUILTIN_THEMES['usagii-dark'][safetyVar]);
      }
      expect(imported.failingAaPairs.length).toBeGreaterThan(0);
      expect(imported.tokenColors).toHaveLength(1);
      expect(imported.tokenColors[0]?.settings.foreground).toBe('#C586C0');

      const updatedSettings: AppearanceSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: 'dark',
        darkSlot: imported.themeId,
      };
      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-update-slot',
        type: 'appearance.settings.update',
        payload: { settings: updatedSettings },
      });
      const updatedMsg = await client.nextMessage();
      expect(updatedMsg.type).toBe('appearance.state');
      if (updatedMsg.type !== 'appearance.state') return;
      expect(updatedMsg.id).toBe('req-update-slot');
      expect(updatedMsg.payload.settings).toEqual(updatedSettings);
      expect(updatedMsg.payload.themes).toHaveLength(1);

      // Re-importing with differently ordered keys and an ignored warning override keeps the same normalized digest.
      currentParsed = createSyntheticDarkParsedTheme({
        colors: {
          focusBorder: '#abcdef',
          'editorWarning.foreground': '#fedcba',
          'sideBar.background': '#252526',
          'editor.foreground': '#1e1e1e',
          'editor.background': '#1e1e1e',
        },
      });
      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-refresh-same',
        type: 'theme.import.file',
        payload: { sourceApp: 'vscode', discoveryId: primaryEntry.id },
      });
      const refreshedSameMsg = await client.nextMessage();
      expect(refreshedSameMsg.type).toBe('theme.import.result');
      if (refreshedSameMsg.type !== 'theme.import.result') return;
      expect(refreshedSameMsg.id).toBe('req-refresh-same');
      expect(refreshedSameMsg.payload.theme.themeId).toBe(imported.themeId);
      expect(refreshedSameMsg.payload.theme.digest).toBe(imported.digest);

      // Changing an inherited color changes the normalized digest while preserving themeId.
      currentParsed = createSyntheticDarkParsedTheme({
        colors: {
          'editor.background': '#1e1e1e',
          'editor.foreground': '#1e1e1e',
          'sideBar.background': '#2b2d30',
          'editorWarning.foreground': '#112233',
        },
      });
      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-refresh-color',
        type: 'theme.import.file',
        payload: { sourceApp: 'vscode', discoveryId: primaryEntry.id },
      });
      const refreshedColorMsg = await client.nextMessage();
      expect(refreshedColorMsg.type).toBe('theme.import.result');
      if (refreshedColorMsg.type !== 'theme.import.result') return;
      expect(refreshedColorMsg.id).toBe('req-refresh-color');
      expect(refreshedColorMsg.payload.theme.themeId).toBe(imported.themeId);
      expect(refreshedColorMsg.payload.theme.digest).not.toBe(imported.digest);

      // Changing a TextMate rule also changes the normalized digest while preserving themeId.
      currentParsed = createSyntheticDarkParsedTheme({
        colors: {
          'editor.background': '#1e1e1e',
          'editor.foreground': '#1e1e1e',
          'sideBar.background': '#2b2d30',
          'editorWarning.foreground': '#112233',
        },
        tokenColors: [
          {
            name: 'Keywords',
            scope: 'keyword.control',
            settings: { foreground: '#D7BA7D', fontStyle: 'italic' },
          },
        ],
      });
      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-refresh-rule',
        type: 'theme.import.file',
        payload: { sourceApp: 'vscode', discoveryId: primaryEntry.id },
      });
      const refreshedRuleMsg = await client.nextMessage();
      expect(refreshedRuleMsg.type).toBe('theme.import.result');
      if (refreshedRuleMsg.type !== 'theme.import.result') return;
      expect(refreshedRuleMsg.id).toBe('req-refresh-rule');
      expect(refreshedRuleMsg.payload.theme.themeId).toBe(imported.themeId);
      expect(refreshedRuleMsg.payload.theme.digest).not.toBe(
        refreshedColorMsg.payload.theme.digest,
      );

      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-delete-theme',
        type: 'theme.delete',
        payload: { themeId: imported.themeId },
      });
      const deletedMsg = await client.nextMessage();
      expect(deletedMsg.type).toBe('appearance.state');
      if (deletedMsg.type !== 'appearance.state') return;
      expect(deletedMsg.id).toBe('req-delete-theme');
      expect(deletedMsg.payload.themes).toEqual([]);
      expect(deletedMsg.payload.settings.darkSlot).toBe('usagii-dark');
      expect(deletedMsg.payload.settings.mode).toBe('dark');
    } finally {
      await client.close();
    }
  });

  test('returns correlated stable error without payload fragments or store writes on corrupt import after selection', async () => {
    const store = createInMemoryStoreSpy();
    const discovered = createDiscoveredFixtureEntries();
    const primaryEntry = discovered[0];
    expect(primaryEntry).toBeDefined();
    if (!primaryEntry) return;

    let failParse = false;
    const pipeName = await startAppearanceServer({
      store,
      scan: () => discovered,
      parse: () => {
        if (failParse) {
          throw new ThemeParseError(
            'malformed_jsonc',
            'Malformed JSONC near "LEAKED_PAYLOAD_FRAGMENT" in C:\\synthetic-editors\\secret-file.jsonc',
          );
        }
        return createSyntheticDarkParsedTheme();
      },
    });

    const client = await connectPipe(pipeName);
    try {
      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-seed-import',
        type: 'theme.import.file',
        payload: { sourceApp: 'vscode', discoveryId: primaryEntry.id },
      });
      const importedMsg = await client.nextMessage();
      expect(importedMsg.type).toBe('theme.import.result');
      if (importedMsg.type !== 'theme.import.result') return;

      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-seed-select',
        type: 'appearance.settings.update',
        payload: {
          settings: {
            ...DEFAULT_APPEARANCE_SETTINGS,
            darkSlot: importedMsg.payload.theme.themeId,
          },
        },
      });
      const selectedMsg = await client.nextMessage();
      expect(selectedMsg.type).toBe('appearance.state');

      const writesBeforeFailure = store.writeCount();
      failParse = true;

      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-corrupt-import',
        type: 'theme.import.file',
        payload: { sourceApp: 'vscode', discoveryId: primaryEntry.id },
      });
      const errorMsg = await client.nextMessage();
      expect(errorMsg.type).toBe('error');
      if (errorMsg.type !== 'error') return;
      expect(errorMsg.id).toBe('req-corrupt-import');
      expect(errorMsg.payload.code).toBe('malformed_jsonc');
      expect(errorMsg.payload.message).not.toContain('LEAKED_PAYLOAD_FRAGMENT');
      expect(errorMsg.payload.message).not.toContain('secret-file.jsonc');
      expect(store.writeCount()).toBe(writesBeforeFailure);

      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-state-intact',
        type: 'appearance.state.get',
        payload: {},
      });
      const stateAfter = await client.nextMessage();
      expect(stateAfter.type).toBe('appearance.state');
      if (stateAfter.type !== 'appearance.state') return;
      expect(stateAfter.id).toBe('req-state-intact');
      expect(stateAfter.payload.settings.darkSlot).toBe(importedMsg.payload.theme.themeId);
      expect(stateAfter.payload.themes).toHaveLength(1);
      expect(stateAfter.payload.themes[0]?.digest).toBe(importedMsg.payload.theme.digest);
    } finally {
      await client.close();
    }
  });

  test('supports direct file import and rejects missing discovery id without writing to store', async () => {
    const store = createInMemoryStoreSpy();
    const discovered = createDiscoveredFixtureEntries();
    const parseCalls: ParseCall[] = [];
    const directPath = 'C:\\synthetic-files\\custom\\my-light.jsonc';

    const pipeName = await startAppearanceServer({
      store,
      scan: () => discovered,
      parse: (entryPath, options) => {
        parseCalls.push({ entryPath, options });
        return {
          name: 'Custom Light',
          uiTheme: 'vs',
          colors: {
            'editor.background': '#FAF8F5',
            'editor.foreground': '#1F1B18',
            'editorWarning.foreground': '#000000',
          },
          tokenColors: [
            {
              name: 'Strings',
              scope: 'string.quoted',
              settings: { foreground: '#22863A' },
            },
          ],
          includedFiles: [],
        };
      },
    });

    const client = await connectPipe(pipeName);
    try {
      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-direct-file',
        type: 'theme.import.file',
        payload: { sourceApp: 'file', sourcePath: directPath },
      });
      const importedMsg = await client.nextMessage();
      expect(importedMsg.type).toBe('theme.import.result');
      if (importedMsg.type !== 'theme.import.result') return;
      expect(importedMsg.id).toBe('req-direct-file');
      expect(importedMsg.payload.theme.sourceApp).toBe('file');
      expect(importedMsg.payload.theme.sourcePath).toBe(directPath);
      expect(importedMsg.payload.theme.slotKind).toBe('light');
      for (const safetyVar of LOCKED_SAFETY_TOKENS) {
        expect(importedMsg.payload.theme.tokens[safetyVar]).toBe(
          BUILTIN_THEMES['usagii-warm-light'][safetyVar],
        );
      }
      expect(parseCalls).toHaveLength(1);
      expect(parseCalls[0]?.entryPath).toBe(directPath);
      expect(parseCalls[0]?.options?.allowedRootDir).toBe('C:\\synthetic-files\\custom');

      const writesBeforeMissing = store.writeCount();
      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-missing-discovery',
        type: 'theme.import.file',
        payload: {
          sourceApp: 'cursor',
          discoveryId: 'cursor:missing.ext-1.0.0:themes/missing.json',
        },
      });
      const missingErr = await client.nextMessage();
      expect(missingErr.type).toBe('error');
      if (missingErr.type !== 'error') return;
      expect(missingErr.id).toBe('req-missing-discovery');
      expect(missingErr.payload.code.length).toBeGreaterThan(0);
      expect(missingErr.payload.code).not.toBe('unsupported_inbound');
      expect(missingErr.payload.message).not.toContain('missing.ext-1.0.0');
      expect(store.writeCount()).toBe(writesBeforeMissing);
    } finally {
      await client.close();
    }
  });

  test('rejects unsolicited result frames and v2 frames without calling store', async () => {
    const store = createInMemoryStoreSpy();
    const pipeName = await startAppearanceServer({
      store,
      scan: () => [],
      parse: () => createSyntheticDarkParsedTheme(),
    });

    const client = await connectPipe(pipeName);
    try {
      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-unsolicited-scan',
        type: 'theme.scan.result',
        payload: { entries: [] },
      });
      const err1 = await client.nextMessage();
      expect(err1.type).toBe('error');
      if (err1.type === 'error') {
        expect(err1.id).toBe('req-unsolicited-scan');
        expect(err1.payload.code).toBe('unsupported_inbound');
      }

      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-unsolicited-state',
        type: 'appearance.state',
        payload: { settings: DEFAULT_APPEARANCE_SETTINGS, themes: [] },
      });
      const err2 = await client.nextMessage();
      expect(err2.type).toBe('error');
      if (err2.type === 'error') {
        expect(err2.id).toBe('req-unsolicited-state');
        expect(err2.payload.code).toBe('unsupported_inbound');
      }

      client.send(
        JSON.stringify({
          v: 2,
          id: 'req-v2-appearance',
          type: 'appearance.state.get',
          payload: {},
        }),
      );
      const err3 = await client.nextMessage();
      expect(err3.type).toBe('error');
      if (err3.type === 'error') {
        expect(err3.payload.code).toBe('unsupported_version');
      }

      expect(store.calls).toEqual([]);
    } finally {
      await client.close();
    }
  });

  test('returns appearance_unavailable when EnginePipeServer has no appearance service configured', async () => {
    const pipeName = uniquePipeName();
    const server = new EnginePipeServer({ pipeName });
    servers.push(server);
    await server.listen();

    const client = await connectPipe(pipeName);
    try {
      client.sendMessage({
        v: PROTOCOL_VERSION,
        id: 'req-no-service',
        type: 'appearance.state.get',
        payload: {},
      });
      const err = await client.nextMessage();
      expect(err.type).toBe('error');
      if (err.type === 'error') {
        expect(err.id).toBe('req-no-service');
        expect(err.payload.code).toBe('appearance_unavailable');
      }
    } finally {
      await client.close();
    }
  });
});
