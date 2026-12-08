import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const ENGINE_SIDECAR_WIN64 = join(
  REPO_ROOT,
  'src-tauri',
  'binaries',
  'usagii-engine-x86_64-pc-windows-msvc.exe',
);

/** Sanitizes an instance name into a safe lowercase slug matching `user::sanitize_dev_instance`. */
export function sanitizeInstanceName(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .slice(0, 32)
    .replace(/^-+|-+$/g, '');
  return slug || 'worktree';
}

async function isPortFree(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolvePromise) => {
    const server = createServer();
    server.unref();
    server.once('error', () => resolvePromise(false));
    server.once('listening', () => {
      server.close(() => resolvePromise(true));
    });
    server.listen(port, '127.0.0.1');
  });
}

async function findFreePort(startPort: number, maxAttempts = 50): Promise<number> {
  for (let offset = 0; offset < maxAttempts; offset++) {
    const candidate = startPort + offset;
    if (await isPortFree(candidate)) {
      return candidate;
    }
  }
  throw new Error(`No free TCP port found in range ${startPort}-${startPort + maxAttempts - 1}`);
}

export interface ParsedArgs {
  name?: string;
  port?: number;
  profileDb?: string;
  passthrough: string[];
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const result: ParsedArgs = { passthrough: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === '--') {
      result.passthrough.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '--name') {
      const next = argv[++i];
      if (!next) throw new Error('--name requires a value');
      result.name = next;
    } else if (arg === '--port') {
      const next = argv[++i];
      const parsed = Number(next);
      if (!next || !Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
        throw new Error('--port requires an integer between 1024 and 65535');
      }
      result.port = parsed;
    } else if (arg === '--profile-db') {
      const next = argv[++i];
      if (!next) throw new Error('--profile-db requires a path');
      result.profileDb = next;
    } else {
      result.passthrough.push(arg);
    }
  }
  return result;
}

async function ensureEngineSidecar(): Promise<void> {
  if (process.platform !== 'win32' || existsSync(ENGINE_SIDECAR_WIN64)) {
    return;
  }
  console.log('[tauri-dev-isolated] building missing engine sidecar (bun run build:engine)...');
  const build = Bun.spawn(['bun', 'run', 'build:engine'], {
    cwd: REPO_ROOT,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const code = await build.exited;
  if (code !== 0) {
    throw new Error(`bun run build:engine exited with code ${code}`);
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const instanceName = sanitizeInstanceName(args.name ?? basename(REPO_ROOT));
  const port = args.port ?? (await findFreePort(1421));

  const localAppData = process.env.LOCALAPPDATA;
  if (!args.profileDb && !localAppData) {
    throw new Error('LOCALAPPDATA is not set; pass --profile-db <path> explicitly');
  }
  const profileDb =
    args.profileDb ??
    join(localAppData ?? '', 'Usagii', 'dev-instances', instanceName, 'profile.db');
  mkdirSync(dirname(profileDb), { recursive: true });

  await ensureEngineSidecar();

  // Tauri identifier segments must be alphanumeric/hyphens/dots (no underscores).
  const identifierSegment = instanceName.replaceAll('_', '-');
  const identifier = `app.usagii.desktop.dev.${identifierSegment}`;
  const tauriConfig = JSON.stringify({
    identifier,
    productName: `Usagii (${instanceName})`,
    build: {
      devUrl: `http://localhost:${port}`,
    },
  });

  console.log(`[tauri-dev-isolated] instance:   ${instanceName}`);
  console.log(`[tauri-dev-isolated] identifier: ${identifier}`);
  console.log(`[tauri-dev-isolated] devUrl:     http://localhost:${port}`);
  console.log(`[tauri-dev-isolated] profileDb:  ${profileDb}`);

  const proc = Bun.spawn(
    ['bun', 'run', 'tauri', 'dev', '--config', tauriConfig, ...args.passthrough],
    {
      cwd: REPO_ROOT,
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
      env: {
        ...process.env,
        USAGII_DEV_INSTANCE: instanceName,
        USAGII_PROFILE_DB: profileDb,
        VITE_PORT: String(port),
      },
    },
  );

  const exitCode = await proc.exited;
  process.exit(exitCode);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`[tauri-dev-isolated] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
