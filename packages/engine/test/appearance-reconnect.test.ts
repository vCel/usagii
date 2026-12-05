import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUILTIN_THEMES,
  COLOR_TOKEN_VARS,
  DEFAULT_APPEARANCE_SETTINGS,
  decodeMessage,
  encodeMessage,
  LOCKED_SAFETY_TOKENS,
  type Message,
  PROTOCOL_VERSION,
} from '@usagii/shared';

const ENTRY = join(import.meta.dir, '..', 'src', 'main.ts');
const WAIT_MS = 8000;

async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), WAIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function hasType<K extends Message['type']>(
  message: Message,
  kind: K,
): message is Extract<Message, { type: K }> {
  return message.type === kind;
}

class EngineConnection {
  readonly closed: Promise<void>;

  constructor(private readonly socket: net.Socket) {
    this.closed = new Promise((resolve) => socket.once('close', () => resolve()));
    socket.on('error', () => socket.destroy());
  }

  async request<K extends Message['type']>(
    message: Message,
    kind: K,
  ): Promise<Extract<Message, { type: K }>> {
    if (this.socket.destroyed) throw new Error('Engine pipe closed');
    let line = '';
    let read: (chunk: string) => void = () => {};
    try {
      const reply = new Promise<Message>((resolve, reject) => {
        read = (chunk) => {
          line += chunk;
          const newline = line.indexOf('\n');
          if (newline === -1) return;
          try {
            resolve(decodeMessage(line.slice(0, newline)));
          } catch (error) {
            reject(error);
          }
        };
        this.socket.on('data', read);
        this.socket.write(`${encodeMessage(message)}\n`);
      });
      const received = await bounded(
        Promise.race([
          reply,
          this.closed.then(() => {
            throw new Error('Engine pipe closed');
          }),
        ]),
        kind,
      );
      expect(received.id).toBe(message.id);
      if (!hasType(received, kind)) {
        const detail = received.type === 'error' ? ` (${received.payload.code})` : '';
        throw new Error(`Expected ${kind}, received ${received.type}${detail}`);
      }
      return received;
    } finally {
      this.socket.off('data', read);
    }
  }

  destroy() {
    this.socket.destroy();
  }
}

function envelope() {
  return { id: randomUUID(), v: PROTOCOL_VERSION } as const;
}

function testNames() {
  const tag = randomUUID();
  return {
    pipe: `\\\\.\\pipe\\usagii-appearance-reconnect-${tag}`,
    lock: `Local\\usagii-appearance-reconnect-${tag}`,
  };
}

function stateGet(): Message {
  return { ...envelope(), type: 'appearance.state.get', payload: {} };
}

async function withScratch(run: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'usagii-appearance-reconnect-'));
  try {
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function withEngine(
  root: string,
  names: ReturnType<typeof testNames>,
  profile: string | undefined,
  run: (engine: {
    connect: () => Promise<EngineConnection | undefined>;
    child: Bun.Subprocess;
    localAppData: string;
  }) => Promise<void>,
  makeFixture?: (userProfile: string) => void,
) {
  const home = mkdtempSync(join(root, 'child-'));
  const localAppData = join(home, 'Local');
  const userProfile = join(home, 'User');
  mkdirSync(localAppData);
  mkdirSync(userProfile);
  makeFixture?.(userProfile);
  const child = Bun.spawn(
    [
      process.execPath,
      ENTRY,
      '--pipe',
      names.pipe,
      '--lock',
      names.lock,
      ...(profile === undefined ? [] : ['--profile-db', profile]),
    ],
    {
      // PATH and APPDATA hide installed harness CLIs from the startup probe: real vendor CLIs would
      // run first-time setup inside the scratch profile and keep it locked after the engine exits.
      env: {
        ...process.env,
        LOCALAPPDATA: localAppData,
        USERPROFILE: userProfile,
        APPDATA: join(home, 'Roaming'),
        PATH: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'),
      },
      stdout: 'ignore',
      stderr: 'inherit',
    },
  );
  let socket: net.Socket | undefined;
  const connect = async () => {
    const deadline = performance.now() + WAIT_MS;
    while (performance.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) return undefined;
      const attempt = net.createConnection(names.pipe);
      socket = attempt;
      attempt.setEncoding('utf8');
      const connection = new EngineConnection(attempt);
      const connected = await bounded(
        Promise.race([
          new Promise<boolean>((resolve) => attempt.once('connect', () => resolve(true))),
          connection.closed.then(() => false),
          child.exited.then(() => false),
        ]),
        'engine pipe connect',
      );
      if (connected) {
        const { payload: ack } = await connection.request(
          { ...envelope(), type: 'hello', payload: { client: 'shell' } },
          'hello.ack',
        );
        expect(ack.pid).toBe(child.pid);
        expect(ack.engineVersion.length).toBeGreaterThan(0);
        return connection;
      }
      connection.destroy();
      await Bun.sleep(25);
    }
    throw new Error('Engine did not open its test pipe');
  };
  try {
    await run({ connect, child, localAppData });
  } finally {
    socket?.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await bounded(child.exited, 'test engine exit');
  }
}

async function requireConnection(connect: () => Promise<EngineConnection | undefined>) {
  const connection = await connect();
  if (connection === undefined) throw new Error('Test engine exited before hello.ack');
  return connection;
}

async function quit(connection: EngineConnection, child: Bun.Subprocess) {
  await connection.request(
    { ...envelope(), type: 'engine.quit', payload: { drainTimeoutMs: 1000 } },
    'engine.status',
  );
  expect(await bounded(child.exited, 'engine.quit exit')).toBe(0);
}

function writeTheme(path: string, sidebar: string) {
  writeFileSync(
    path,
    `// Synthetic dark theme
{
  "name": "Reconnect Dark",
  "type": "dark",
  "colors": {
    "editor.background": "#1E1E1E",
    "editor.foreground": "#1E1E1E",
    "sideBar.background": "${sidebar}",
  },
  "tokenColors": [{
    "scope": "keyword.control",
    "settings": { "foreground": "#C586C0", "fontStyle": "bold" },
  }],
}
`,
  );
}

test('source engine recovers the selected validated snapshot after a forced termination', async () => {
  await withScratch(async (root) => {
    const profile = join(root, 'explicit profile', 'profile.db');
    const names = testNames();
    let sourcePath = '';
    await withEngine(
      root,
      names,
      profile,
      async ({ connect, child, localAppData }) => {
        const first = await requireConnection(connect);
        const { payload: scan } = await first.request(
          { ...envelope(), type: 'theme.scan', payload: {} },
          'theme.scan.result',
        );
        expect(scan.entries).toHaveLength(1);
        const entry = scan.entries[0];
        if (entry === undefined) throw new Error('Expected the private VS Code discovery');
        expect(entry).toMatchObject({
          id: 'vscode:acme.reconnect-1.0.0:reconnect.jsonc',
          label: 'Reconnect Dark',
          sourceApp: 'vscode',
          themePath: sourcePath,
        });

        const importRequest = (): Message => ({
          ...envelope(),
          type: 'theme.import.file',
          payload: { sourceApp: 'vscode', discoveryId: entry.id },
        });
        const {
          payload: { theme },
        } = await first.request(importRequest(), 'theme.import.result');
        expect(theme).toMatchObject({
          label: 'Reconnect Dark',
          slotKind: 'dark',
          sourceApp: 'vscode',
          sourcePath,
        });
        expect(theme.themeId).toMatch(/^import-[0-9a-f]{64}$/);
        expect(theme.digest).toMatch(/^[0-9a-f]{64}$/);
        expect(Object.keys(theme.tokens).sort()).toEqual([...COLOR_TOKEN_VARS].sort());
        for (const tokenVar of LOCKED_SAFETY_TOKENS) {
          expect(theme.tokens[tokenVar]).toBe(BUILTIN_THEMES['usagii-dark'][tokenVar]);
        }
        expect(theme.failingAaPairs.length).toBeGreaterThan(0);
        expect(theme.tokenColors).toEqual([
          {
            scope: 'keyword.control',
            settings: { foreground: '#C586C0', fontStyle: 'bold' },
          },
        ]);

        const settings = {
          ...DEFAULT_APPEARANCE_SETTINGS,
          mode: 'dark' as const,
          darkSlot: theme.themeId,
          reduceMotion: 'on' as const,
          highContrast: 'on' as const,
          reduceTransparency: true,
        };
        const { payload: selected } = await first.request(
          { ...envelope(), type: 'appearance.settings.update', payload: { settings } },
          'appearance.state',
        );
        expect(selected).toEqual({ settings, themes: [theme] });
        expect(existsSync(profile)).toBe(true);
        expect(existsSync(join(localAppData, 'Usagii'))).toBe(false);
        rmSync(sourcePath);
        expect((await first.request(stateGet(), 'appearance.state')).payload).toEqual(selected);

        writeTheme(sourcePath, '#2B2D30');
        const { payload: refreshed } = await first.request(importRequest(), 'theme.import.result');
        expect(refreshed.theme.themeId).toBe(theme.themeId);
        expect(refreshed.theme.digest).not.toBe(theme.digest);
        const persisted = { settings, themes: [refreshed.theme] };
        expect((await first.request(stateGet(), 'appearance.state')).payload).toEqual(persisted);

        writeFileSync(sourcePath, '{ "colors": [');
        const { payload: failure } = await first.request(importRequest(), 'error');
        expect(failure.code).toBe('malformed_jsonc');
        expect((await first.request(stateGet(), 'appearance.state')).payload).toEqual(persisted);
        rmSync(sourcePath);

        child.kill('SIGKILL');
        await bounded(child.exited, 'killed engine exit');
        await bounded(first.closed, 'old pipe EOF');
        let oldPipeError: unknown;
        try {
          await first.request(stateGet(), 'appearance.state');
        } catch (error) {
          oldPipeError = error;
        }
        expect(oldPipeError).toBeInstanceOf(Error);
        expect(String(oldPipeError)).toContain('Engine pipe closed');

        await withEngine(root, names, profile, async (replacement) => {
          const second = await requireConnection(replacement.connect);
          expect(replacement.child.pid).not.toBe(child.pid);
          expect(existsSync(sourcePath)).toBe(false);
          expect((await second.request(stateGet(), 'appearance.state')).payload).toEqual(persisted);
          await quit(second, replacement.child);
        });
      },
      (userProfile) => {
        const extension = join(userProfile, '.vscode', 'extensions', 'acme.reconnect-1.0.0');
        mkdirSync(extension, { recursive: true });
        writeFileSync(
          join(extension, 'package.json'),
          JSON.stringify({
            name: 'reconnect',
            publisher: 'acme',
            version: '1.0.0',
            contributes: {
              themes: [{ label: 'Reconnect Dark', uiTheme: 'vs-dark', path: './reconnect.jsonc' }],
            },
          }),
        );
        sourcePath = join(extension, 'reconnect.jsonc');
        writeTheme(sourcePath, '#252526');
      },
    );
  });
}, 45000);

test('an unoverridden source engine creates its default profile only under private LOCALAPPDATA', async () => {
  await withScratch(async (root) => {
    await withEngine(root, testNames(), undefined, async ({ connect, child, localAppData }) => {
      const connection = await requireConnection(connect);
      expect(existsSync(join(localAppData, 'Usagii', 'profiles', 'default', 'profile.db'))).toBe(
        true,
      );
      expect((await connection.request(stateGet(), 'appearance.state')).payload).toEqual({
        settings: DEFAULT_APPEARANCE_SETTINGS,
        themes: [],
      });
      await quit(connection, child);
    });
  });
}, 25000);

test('a failed profile startup releases its mutex for the next engine', async () => {
  await withScratch(async (root) => {
    const names = testNames();
    const notADirectory = join(root, 'file');
    writeFileSync(notADirectory, 'not a directory');
    await withEngine(root, names, join(notADirectory, 'profile.db'), async ({ connect, child }) => {
      expect(await connect()).toBeUndefined();
      const exit = await bounded(child.exited, 'failed profile startup');
      expect(exit).not.toBe(0);
      expect(exit).not.toBe(42);
    });
    await withEngine(root, names, join(root, 'valid', 'profile.db'), async ({ connect, child }) => {
      await quit(await requireConnection(connect), child);
    });
  });
}, 30000);
