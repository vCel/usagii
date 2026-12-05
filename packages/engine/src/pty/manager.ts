import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import type { TerminalProfileId } from '@usagii/shared';
import {
  attachProcessTreeGuard,
  buildSafeChildEnv,
  buildWorktreeSpawnSpec,
  type ProcessTreeGuard,
} from '../acp/transport/process-tree';
import {
  defaultShellProbe,
  listAvailableProfiles,
  resolveDefaultShell,
  resolveShell,
  type ShellProbe,
} from './profiles';

const MAX_PTY_BUFFER_BYTES = 262_144;
const CLOSE_WAIT_TIMEOUT_MS = 1_500;

export interface PtyHandle {
  write(data: string): unknown;
  resize(cols: number, rows: number): void;
  close(): void;
}

export interface PtyProcessHandle {
  readonly pid?: number;
  readonly terminal?: PtyHandle | null;
  readonly exited: Promise<number>;
  kill(): void;
}

export type PtySpawnFn = (
  command: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly terminal: {
      readonly cols: number;
      readonly rows: number;
      readonly data: (terminal: unknown, data: string | Uint8Array) => void;
    };
  },
) => PtyProcessHandle;

interface TerminalSession {
  readonly terminalId: string;
  readonly envKind: 'windows' | 'wsl';
  readonly proc: PtyProcessHandle;
  readonly terminal: PtyHandle;
  readonly guard: ProcessTreeGuard | null;
  buffer: Buffer;
  baseByte: number;
  nextByte: number;
  exited: boolean;
  exitCode: number | null;
  closing: boolean;
}

function clampCols(cols: number): number {
  return Math.max(20, Math.min(400, Math.trunc(cols)));
}

function clampRows(rows: number): number {
  return Math.max(5, Math.min(120, Math.trunc(rows)));
}

/** Continuation bytes (10xxxxxx) at the start of `buf`, at most 3. */
export function utf8LeadingContinuation(buf: Uint8Array): number {
  let n = 0;
  while (n < 3 && n < buf.length && ((buf[n] ?? 0) & 0xc0) === 0x80) n += 1;
  return n;
}

/** Bytes at the end of `buf` that start a UTF-8 sequence not yet complete. */
export function utf8IncompleteTail(buf: Uint8Array): number {
  for (let back = 1; back <= Math.min(4, buf.length); back += 1) {
    const byte = buf[buf.length - back] ?? 0;
    if ((byte & 0xc0) === 0x80) continue; // continuation: keep looking for the lead byte
    const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return need > back ? back : 0;
  }
  return 0;
}

const defaultPtySpawn: PtySpawnFn = (command, options) =>
  Bun.spawn([...command], {
    cwd: options.cwd,
    env: options.env as Record<string, string>,
    terminal: {
      cols: options.terminal.cols,
      rows: options.terminal.rows,
      data: options.terminal.data,
    },
  });

/**
 * Interactive ConPTY / WSL2 PTY terminal session manager for M4 daily work.
 * Holds a bounded 256 KiB volatile ring buffer (never persisted to SQLite)
 * and enforces the K7 termination order (`kill -> await exited -> terminal.close`).
 */
export class PtyTerminalManager {
  private readonly spawnImpl: PtySpawnFn;
  private readonly baseEnv: Readonly<Record<string, string | undefined>>;
  private readonly sessions = new Map<string, TerminalSession>();
  private readonly probe: ShellProbe;

  constructor(
    options: {
      readonly spawnImpl?: PtySpawnFn;
      readonly baseEnv?: Readonly<Record<string, string | undefined>>;
      readonly probe?: ShellProbe;
    } = {},
  ) {
    this.spawnImpl = options.spawnImpl ?? defaultPtySpawn;
    this.baseEnv = options.baseEnv ?? process.env;
    this.probe = options.probe ?? defaultShellProbe(this.baseEnv);
  }

  /** The user's home folder: where a terminal starts when no project is open. */
  private homeDir(): string {
    return (
      (this.probe.platform === 'win32' ? this.baseEnv.USERPROFILE : this.baseEnv.HOME) ?? homedir()
    );
  }

  /** Shell profiles that can start on this machine (for the new-terminal menu). */
  profiles(): ReturnType<typeof listAvailableProfiles> {
    return listAvailableProfiles(this.probe);
  }

  open(input: {
    /** Omitted = no project open: start in the user's home folder (never a WSL distro). */
    readonly worktreeRoot?: string;
    readonly cols: number;
    readonly rows: number;
    readonly distro?: string;
    readonly profile?: TerminalProfileId;
  }): {
    readonly terminalId: string;
    readonly envKind: 'windows' | 'wsl';
    readonly cols: number;
    readonly rows: number;
    readonly profile: TerminalProfileId;
  } {
    const cols = clampCols(input.cols);
    const rows = clampRows(input.rows);
    const spec = input.worktreeRoot
      ? buildWorktreeSpawnSpec({
          worktreeRoot: input.worktreeRoot,
          command: '__pty_shell__',
          args: [],
          distro: input.distro,
        })
      : ({
          kind: 'windows',
          cwd: this.homeDir(),
          args: [] as string[],
          distro: undefined,
        } as const);

    // WSL worktrees always start the distro shell; others start the requested profile, or the platform
    // default when none is requested. Nothing is hardcoded: every profile is probed on this machine.
    const shell =
      spec.kind === 'wsl'
        ? null
        : input.profile
          ? resolveShell(input.profile, this.probe)
          : resolveDefaultShell(this.probe);
    if (spec.kind !== 'wsl' && !shell) throw new Error('profile_unavailable');
    const profile: TerminalProfileId = shell?.profile ?? 'wsl';
    const command =
      spec.kind === 'wsl' || !shell
        ? [
            'wsl.exe',
            '-d',
            spec.distro ?? input.distro ?? 'Ubuntu',
            '--cd',
            spec.args[3] ?? '/',
            '--',
            'sh',
          ]
        : [...shell.command];
    const safeEnv = buildSafeChildEnv(this.baseEnv, []);
    const terminalId = `pty-${randomUUID().slice(0, 12)}`;

    let sessionRef: TerminalSession | undefined;
    const proc = this.spawnImpl(command, {
      cwd: spec.kind === 'windows' ? spec.cwd : undefined,
      env: safeEnv,
      terminal: {
        cols,
        rows,
        data: (_terminal, chunk) => {
          if (!sessionRef) return;
          const bytes =
            typeof chunk === 'string'
              ? Buffer.from(chunk, 'utf8')
              : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          if (bytes.length === 0) return;

          const combined = Buffer.concat([sessionRef.buffer, bytes]);
          if (combined.length > MAX_PTY_BUFFER_BYTES) {
            const drop = combined.length - MAX_PTY_BUFFER_BYTES;
            sessionRef.buffer = combined.subarray(drop);
            sessionRef.baseByte += drop;
          } else {
            sessionRef.buffer = combined;
          }
          sessionRef.nextByte += bytes.length;
        },
      },
    });

    if (!proc.terminal) {
      proc.kill();
      throw new Error('terminal_open_failed');
    }

    const guard = typeof proc.pid === 'number' ? attachProcessTreeGuard(proc.pid) : null;
    const session: TerminalSession = {
      terminalId,
      envKind: spec.kind,
      proc,
      terminal: proc.terminal,
      guard,
      buffer: Buffer.alloc(0),
      baseByte: 0,
      nextByte: 0,
      exited: false,
      exitCode: null,
      closing: false,
    };
    sessionRef = session;
    this.sessions.set(terminalId, session);

    void proc.exited
      .then((code) => {
        session.exited = true;
        session.exitCode = code;
      })
      .catch(() => {
        session.exited = true;
        session.exitCode = 1;
      });

    return { terminalId, envKind: spec.kind, cols, rows, profile };
  }

  write(terminalId: string, data: string): boolean {
    const s = this.sessions.get(terminalId);
    if (!s || s.exited || s.closing) return false;
    s.terminal.write(data);
    return true;
  }

  resize(terminalId: string, cols: number, rows: number): boolean {
    const s = this.sessions.get(terminalId);
    if (!s || s.exited || s.closing) return false;
    s.terminal.resize(clampCols(cols), clampRows(rows));
    return true;
  }

  read(
    terminalId: string,
    afterByte: number,
  ): {
    readonly terminalId: string;
    readonly startByte: number;
    readonly nextByte: number;
    readonly data: string;
    readonly exited: boolean;
    readonly exitCode: number | null;
  } | null {
    const s = this.sessions.get(terminalId);
    if (!s) return null;
    const effectiveStart = Math.max(s.baseByte, afterByte);
    if (effectiveStart >= s.nextByte) {
      return {
        terminalId,
        startByte: s.nextByte,
        nextByte: s.nextByte,
        data: '',
        exited: s.exited,
        exitCode: s.exitCode,
      };
    }
    const offset = effectiveStart - s.baseByte;
    // Never split a UTF-8 sequence: skip continuation bytes at the start (ring-buffer trim) and hold back an
    // incomplete trailing sequence until the rest arrives, so the reader's cursor stays on a boundary.
    const view = s.buffer.subarray(offset);
    const head = utf8LeadingContinuation(view);
    const end = view.length - utf8IncompleteTail(view);
    if (end <= head) {
      return {
        terminalId,
        startByte: effectiveStart,
        nextByte: effectiveStart,
        data: '',
        exited: s.exited,
        exitCode: s.exitCode,
      };
    }
    return {
      terminalId,
      startByte: effectiveStart + head,
      nextByte: effectiveStart + end,
      data: view.subarray(head, end).toString('utf8'),
      exited: s.exited,
      exitCode: s.exitCode,
    };
  }

  async close(terminalId: string): Promise<boolean> {
    const s = this.sessions.get(terminalId);
    if (!s) return false;
    this.sessions.delete(terminalId);
    if (s.closing) return true;
    s.closing = true;
    try {
      if (!s.exited) {
        s.proc.kill();
        await Promise.race([
          s.proc.exited.catch(() => 1),
          new Promise<void>((resolve) => {
            const t = setTimeout(resolve, CLOSE_WAIT_TIMEOUT_MS);
            t.unref?.();
          }),
        ]);
      }
      s.guard?.close();
    } finally {
      s.terminal.close();
    }
    return true;
  }

  async disposeAll(): Promise<void> {
    const ids = [...this.sessions.keys()];
    await Promise.all(ids.map((id) => this.close(id)));
  }
}
