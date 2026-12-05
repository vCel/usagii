import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AppearanceSettings,
  type AppearanceState,
  DEFAULT_APPEARANCE_SETTINGS,
  decodeMessage,
  encodeMessage,
  type Message,
  PROTOCOL_VERSION,
} from '../packages/shared/src/index';

const ROOT = join(import.meta.dir, '..');
const BUILD_SCRIPT = join(ROOT, 'scripts', 'build-engine.ts');
const BUILD_MS = 240_000;
const IPC_MS = 8_000;

async function bounded<T>(pending: Promise<T>, label: string, ms = IPC_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function running(child: Bun.Subprocess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

async function reap(child: Bun.Subprocess, label: string): Promise<void> {
  if (running(child)) child.kill('SIGKILL');
  await bounded(child.exited, `${label} cleanup`);
}

function requireIsolatedBuildOption(): void {
  const source = readFileSync(BUILD_SCRIPT, 'utf8');
  // The compiler's own --outfile argument does not keep the wrapper from replacing the sidecar.
  const handlesOutfile =
    /\bprocess\.argv\b/.test(source) &&
    /(?:\.(?:indexOf|includes)\(\s*['"]--outfile['"]\s*\)|\bcase\s+['"]--outfile['"]\s*:|===?\s*['"]--outfile['"]|['"]--outfile['"]\s*===?|\boptions\s*:\s*\{\s*['"]?outfile['"]?\s*:)/.test(
      source,
    );
  expect(handlesOutfile, 'build-engine.ts must accept --outfile in its argv handling').toBe(true);
}

async function buildEngine(outFile: string, env: NodeJS.ProcessEnv): Promise<void> {
  expect(existsSync(outFile)).toBe(false);
  const child = Bun.spawn([process.execPath, BUILD_SCRIPT, '--outfile', outFile], {
    cwd: ROOT,
    env,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  try {
    expect(await bounded(child.exited, 'isolated engine build', BUILD_MS)).toBe(0);
  } finally {
    try {
      if (running(child)) {
        // The wrapper launches a compiler of its own; terminate only the owned build tree.
        const killer = Bun.spawn(['taskkill.exe', '/PID', String(child.pid), '/T', '/F'], {
          stdout: 'inherit',
          stderr: 'inherit',
        });
        try {
          await bounded(killer.exited, 'build tree termination');
        } finally {
          await reap(killer, 'taskkill');
        }
      }
    } finally {
      await reap(child, 'build');
    }
  }
  const output = statSync(outFile);
  expect(output.isFile()).toBe(true);
  expect(output.size).toBeGreaterThan(0);
}

/**
 * The engine probes installed harness CLIs at startup. Hide them (PATH, APPDATA\npm) so the
 * test never runs real vendor CLIs that do first-run setup in the scratch profile and outlive it.
 */
function withoutHarnessDiscovery(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const userProfile = env.USERPROFILE ?? ROOT;
  return {
    ...env,
    PATH: join(env.SystemRoot ?? 'C:\\Windows', 'System32'),
    APPDATA: join(userProfile, 'AppData', 'Roaming'),
  };
}

function envelope() {
  return { id: randomUUID(), v: PROTOCOL_VERSION } as const;
}

function hasType<K extends Message['type']>(
  message: Message,
  kind: K,
): message is Extract<Message, { type: K }> {
  return message.type === kind;
}

async function withEngine<T>(
  exe: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  db: string,
  expectedBuildStamp: string,
  run: (
    request: <K extends Message['type']>(
      message: Message,
      kind: K,
    ) => Promise<Extract<Message, { type: K }>>,
  ) => Promise<T>,
): Promise<T> {
  const tag = randomUUID();
  const pipe = `\\\\.\\pipe\\usagii-compiled-appearance-${tag}`;
  const lock = `Local\\usagii-compiled-appearance-${tag}`;
  const child = Bun.spawn([exe, '--pipe', pipe, '--lock', lock, '--profile-db', db], {
    cwd,
    env: withoutHarnessDiscovery(env),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const exited = child.exited.then((code) => ({ code }));
  let socket: Socket | undefined;
  try {
    const deadline = performance.now() + IPC_MS;
    while (performance.now() < deadline) {
      const attempt = createConnection(pipe);
      socket = attempt;
      attempt.setEncoding('utf8');
      attempt.on('error', () => attempt.destroy());
      const ready = await bounded(
        Promise.race([
          new Promise<boolean>((resolve) => {
            attempt.once('connect', () => resolve(true));
            attempt.once('close', () => resolve(false));
          }),
          exited,
        ]),
        'compiled engine pipe connect',
        Math.max(1, deadline - performance.now()),
      );
      if (typeof ready !== 'boolean') {
        throw new Error(`Relocated engine exited before pipe connect (exit ${ready.code})`);
      }
      if (ready) {
        const closed = new Promise<void>((resolve) => attempt.once('close', () => resolve()));
        async function request<K extends Message['type']>(message: Message, kind: K) {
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
              attempt.on('data', read);
              attempt.write(`${encodeMessage(message)}\n`);
            });
            const result = await bounded(Promise.race([reply, closed, exited]), kind);
            if (result === undefined) throw new Error(`Engine pipe closed before ${kind}`);
            if ('code' in result) {
              throw new Error(`Relocated engine exited before ${kind} (exit ${result.code})`);
            }
            expect(result.id).toBe(message.id);
            if (!hasType(result, kind)) {
              const detail = result.type === 'error' ? ` (${result.payload.code})` : '';
              throw new Error(`Expected ${kind}, received ${result.type}${detail}`);
            }
            return result;
          } finally {
            attempt.off('data', read);
          }
        }

        const { payload: ack } = await request(
          { ...envelope(), type: 'hello', payload: { client: 'shell' } },
          'hello.ack',
        );
        expect(ack.pid).toBe(child.pid);
        expect(ack.engineVersion.length).toBeGreaterThan(0);
        expect(ack.buildStamp).toBe(expectedBuildStamp);
        const result = await run(request);
        await request(
          { ...envelope(), type: 'engine.quit', payload: { drainTimeoutMs: 1000 } },
          'engine.status',
        );
        expect(await bounded(child.exited, 'compiled engine quit')).toBe(0);
        return result;
      }
      attempt.destroy();
      const pause = await Promise.race([Bun.sleep(25), exited]);
      if (pause !== undefined) {
        throw new Error(`Relocated engine exited before pipe connect (exit ${pause.code})`);
      }
    }
    throw new Error('Relocated engine did not open its test pipe');
  } finally {
    socket?.destroy();
    await reap(child, 'compiled engine');
  }
}

function stateGet(): Message {
  return { ...envelope(), type: 'appearance.state.get', payload: {} };
}

test.skipIf(process.platform !== 'win32')(
  'the relocated compiled engine stores appearance settings and snapshots without loose files',
  async () => {
    requireIsolatedBuildOption();
    const root = mkdtempSync(join(tmpdir(), 'usagii-compiled-appearance-'));
    try {
      const localAppData = join(root, 'Local');
      const userProfile = join(root, 'User');
      mkdirSync(localAppData);
      mkdirSync(userProfile);
      const env = { ...process.env, LOCALAPPDATA: localAppData, USERPROFILE: userProfile };
      const outFile = join(root, 'build', 'engine.exe');
      await buildEngine(outFile, env);
      const buildStamp = readFileSync(`${outFile}.build-stamp`, 'utf8').trim();
      expect(buildStamp).not.toBe('');

      const cwd = join(root, 'relocated');
      mkdirSync(cwd);
      const exe = join(cwd, 'engine.exe');
      copyFileSync(outFile, exe, constants.COPYFILE_EXCL);
      rmSync(join(root, 'build'), { recursive: true });

      const db = join(root, 'profile', 'profile.db');
      const sourcePath = join(root, 'synthetic-dark.json');
      writeFileSync(
        sourcePath,
        JSON.stringify({
          name: 'Compiled Probe Dark',
          type: 'dark',
          colors: { 'editor.background': '#1E1E1E', 'editor.foreground': '#D4D4D4' },
        }),
      );
      const saved = await withEngine(exe, cwd, env, db, buildStamp, async (request) => {
        expect((await request(stateGet(), 'appearance.state')).payload).toEqual({
          settings: DEFAULT_APPEARANCE_SETTINGS,
          themes: [],
        });
        const {
          payload: { theme },
        } = await request(
          { ...envelope(), type: 'theme.import.file', payload: { sourceApp: 'file', sourcePath } },
          'theme.import.result',
        );
        expect(theme).toMatchObject({
          label: 'Compiled Probe Dark',
          sourceApp: 'file',
          sourcePath,
          slotKind: 'dark',
        });
        const settings: AppearanceSettings = {
          ...DEFAULT_APPEARANCE_SETTINGS,
          mode: 'dark',
          darkSlot: theme.themeId,
        };
        const expected: AppearanceState = { settings, themes: [theme] };
        const { payload: updated } = await request(
          { ...envelope(), type: 'appearance.settings.update', payload: { settings } },
          'appearance.state',
        );
        expect(updated).toEqual(expected);
        expect((await request(stateGet(), 'appearance.state')).payload).toEqual(expected);
        return expected;
      });
      expect(existsSync(db)).toBe(true);
      rmSync(sourcePath);
      await withEngine(exe, cwd, env, db, buildStamp, async (request) => {
        expect((await request(stateGet(), 'appearance.state')).payload).toEqual(saved);
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  300_000,
);
