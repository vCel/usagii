import { terminalProfileIdSchema } from '@usagii/shared';
import { type Accessor, batch, createSignal } from 'solid-js';
import type { WorkspaceSessionIpc } from '../../lib/engine-ipc';
import {
  type CellSize,
  createXtermScreen,
  type ScreenFactory,
  type TerminalScreen,
} from './screen';
import { observeThemeChanges, readTerminalFont, readTerminalTheme } from './xtermTheme';

/** One terminal session as the UI sees it. */
export interface TerminalSession {
  readonly id: string;
  /** Requested profile (null = platform default); replaced by the engine's resolved profile once open. */
  readonly profile: string | null;
  readonly screen: TerminalScreen;
  readonly exited: boolean;
  readonly exitCode: number | null;
}

export interface TerminalProfilesState {
  readonly available: readonly string[];
  readonly defaultProfile: string | null;
}

export type TerminalModifier = 'ctrl' | 'alt';

export interface TerminalSessionsOptions {
  readonly ipc: Pick<
    WorkspaceSessionIpc,
    | 'openTerminal'
    | 'writeTerminal'
    | 'resizeTerminal'
    | 'readTerminal'
    | 'closeTerminal'
    | 'listTerminalProfiles'
  >;
  /** False when no engine is connected (browser dev build): the view shows why instead of spawning. */
  readonly available: Accessor<boolean>;
  readonly cwd: Accessor<string | null>;
  readonly distro?: Accessor<string | undefined>;
  readonly createScreen?: ScreenFactory;
  readonly openLink?: (url: string) => void;
  /** Called when the last session goes away (e.g. the user typed `exit`). */
  readonly onEmpty?: () => void;
  /** Persistence for small view prefs (key row, list width). Defaults to localStorage. */
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export type TerminalSessionsError = 'unavailable' | 'open_failed' | 'profile_unavailable';

const POLL_ACTIVE_MS = 8;
const POLL_IDLE_MAX_MS = 120;
const POLL_ERROR_MS = 400;
/** A shell that exits non-zero this fast failed to start: keep its tab so the user sees why. */
const FAILED_START_MS = 1500;
const WRITE_CHUNK = 32_768;
const KEY_ROW_PREF = 'ura.terminal.keyRow';
const ASIDE_WIDTH_PREF = 'ura.terminal.asideWidth';
const DEFAULT_SIZE: CellSize = { cols: 100, rows: 30 };

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });

/** Applies sticky key-row modifiers to one typed chunk (only single keystrokes are modified). */
export function applyModifiers(data: string, mods: { ctrl: boolean; alt: boolean }): string {
  if (!mods.ctrl && !mods.alt) return data;
  let out = data;
  if (mods.ctrl && data.length === 1) {
    const code = data.toUpperCase().charCodeAt(0);
    // @ A..Z [ \ ] ^ _  ->  control codes 0..31
    if (code >= 64 && code <= 95) out = String.fromCharCode(code - 64);
    else if (data === ' ') out = '\x00';
    else if (data === '?') out = '\x7f';
  }
  return mods.alt ? `\x1b${out}` : out;
}

/** Escape sequence for a key-row key, honoring armed modifiers (xterm modifier encoding). */
export function keySequence(
  key: 'esc' | 'tab' | 'up' | 'down' | 'left' | 'right' | 'home' | 'end',
  mods: { ctrl: boolean; alt: boolean },
): string {
  const param = 1 + (mods.alt ? 2 : 0) + (mods.ctrl ? 4 : 0);
  const csi = (final: string): string =>
    param === 1 ? `\x1b[${final}` : `\x1b[1;${param}${final}`;
  switch (key) {
    case 'esc':
      return '\x1b';
    case 'tab':
      return mods.alt ? '\x1b\t' : '\t';
    case 'up':
      return csi('A');
    case 'down':
      return csi('B');
    case 'right':
      return csi('C');
    case 'left':
      return csi('D');
    case 'home':
      return csi('H');
    case 'end':
      return csi('F');
  }
}

let sessionSeq = 0;

/**
 * Terminal sessions for the bottom drawer: owns the PTYs (through the engine), their renderers, output
 * polling and view prefs. Lives for the app's lifetime so sessions survive the drawer closing.
 */
export function createTerminalSessions(options: TerminalSessionsOptions) {
  const createScreen = options.createScreen ?? createXtermScreen;
  const storage =
    options.storage === undefined
      ? typeof localStorage !== 'undefined'
        ? localStorage
        : null
      : options.storage;

  const [sessions, setSessions] = createSignal<readonly TerminalSession[]>([]);
  const [activeId, setActiveId] = createSignal<string | null>(null);
  const [error, setError] = createSignal<TerminalSessionsError | null>(null);
  const [profiles, setProfiles] = createSignal<TerminalProfilesState>({
    available: [],
    defaultProfile: null,
  });
  const [keyRowVisible, setKeyRowVisibleSignal] = createSignal(
    storage?.getItem(KEY_ROW_PREF) === 'true',
  );
  const [asideWidth, setAsideWidthSignal] = createSignal(
    Number(storage?.getItem(ASIDE_WIDTH_PREF)) || 160,
  );
  const [mods, setMods] = createSignal({ ctrl: false, alt: false });

  interface Runtime {
    terminalId: string | null;
    cursor: number;
    idle: number;
    timer: ReturnType<typeof setTimeout> | undefined;
    pumping: boolean;
    disposed: boolean;
    writes: Promise<unknown>;
    pendingInput: string;
    openedAt: number;
    lastSize: CellSize | null;
  }
  const runtimes = new Map<string, Runtime>();

  const patch = (id: string, next: Partial<TerminalSession>): void => {
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, ...next } : s)));
  };

  const stopTimer = (rt: Runtime): void => {
    if (rt.timer !== undefined) clearTimeout(rt.timer);
    rt.timer = undefined;
  };

  const schedule = (id: string, rt: Runtime, ms: number): void => {
    stopTimer(rt);
    if (rt.disposed) return;
    rt.timer = setTimeout(() => void pump(id), ms);
  };

  const handleExit = (id: string, rt: Runtime, exitCode: number | null): void => {
    stopTimer(rt);
    const failedStart = (exitCode ?? 0) !== 0 && Date.now() - rt.openedAt < FAILED_START_MS;
    if (failedStart) {
      sessions()
        .find((s) => s.id === id)
        ?.screen.write(`\r\n\x1b[2m[process exited with code ${exitCode}]\x1b[0m\r\n`);
      patch(id, { exited: true, exitCode });
      return;
    }
    // Like VS Code: a shell that ends (e.g. `exit`) closes its tab.
    void close(id);
  };

  async function pump(id: string): Promise<void> {
    const rt = runtimes.get(id);
    const session = sessions().find((s) => s.id === id);
    if (!rt || !session || rt.disposed || rt.pumping || !rt.terminalId) return;
    rt.pumping = true;
    try {
      const out = await options.ipc.readTerminal(rt.terminalId, rt.cursor);
      if (rt.disposed) return;
      if (out.data.length > 0) {
        session.screen.write(out.data);
        rt.idle = 0;
      } else {
        rt.idle += 1;
      }
      rt.cursor = out.nextByte;
      if (out.exited && out.data.length === 0) {
        handleExit(id, rt, out.exitCode);
        return;
      }
      schedule(
        id,
        rt,
        out.data.length > 0
          ? POLL_ACTIVE_MS
          : Math.min(POLL_IDLE_MAX_MS, 16 * 2 ** Math.min(rt.idle, 3)),
      );
    } catch {
      schedule(id, rt, POLL_ERROR_MS);
    } finally {
      rt.pumping = false;
    }
  }

  /** Wake the poller right away (after input), instead of waiting out the idle backoff. */
  const kick = (id: string, rt: Runtime): void => {
    rt.idle = 0;
    if (!rt.pumping) schedule(id, rt, POLL_ACTIVE_MS);
  };

  const sendTo = (id: string, data: string): void => {
    const rt = runtimes.get(id);
    if (!rt || rt.disposed || data.length === 0) return;
    if (!rt.terminalId) {
      rt.pendingInput += data;
      return;
    }
    const terminalId = rt.terminalId;
    // Writes are chained so keystrokes reach the PTY in order, chunked under the frame limit.
    for (let i = 0; i < data.length; i += WRITE_CHUNK) {
      const chunk = data.slice(i, i + WRITE_CHUNK);
      rt.writes = rt.writes
        .then(() => options.ipc.writeTerminal(terminalId, chunk))
        .catch(() => undefined);
    }
    void rt.writes.then(() => kick(id, rt));
  };

  const consumeMods = (): { ctrl: boolean; alt: boolean } => {
    const current = mods();
    if (current.ctrl || current.alt) setMods({ ctrl: false, alt: false });
    return current;
  };

  const resize = (id: string, size: CellSize): void => {
    const rt = runtimes.get(id);
    if (!rt?.terminalId || rt.disposed) return;
    if (rt.lastSize && rt.lastSize.cols === size.cols && rt.lastSize.rows === size.rows) return;
    rt.lastSize = size;
    const terminalId = rt.terminalId;
    rt.writes = rt.writes
      .then(() => options.ipc.resizeTerminal(terminalId, size.cols, size.rows))
      .catch(() => undefined);
  };

  const applyTheme = (): void => {
    if (typeof document === 'undefined') return;
    const theme = readTerminalTheme();
    const font = readTerminalFont();
    for (const s of sessions()) {
      s.screen.setTheme(theme);
      if (!s.screen.setFont) continue;
      s.screen.setFont(font);
      const size = s.screen.fit();
      if (size) resize(s.id, size);
    }
  };
  const stopThemeObserver = observeThemeChanges(applyTheme);

  async function refreshProfiles(): Promise<void> {
    if (!options.available() || !options.ipc.listTerminalProfiles) return;
    try {
      const result = await options.ipc.listTerminalProfiles();
      setProfiles({ available: result.available, defaultProfile: result.defaultProfile });
    } catch {
      // Keep the last known list; the default profile still works.
    }
  }

  /** Opens a new session with `profile` (null = platform default) and makes it active. */
  async function create(profile: string | null = null): Promise<string | null> {
    if (!options.available()) {
      setError('unavailable');
      return null;
    }
    // No project open is fine: the engine starts the shell in the user's home folder.
    const cwd = options.cwd();
    setError(null);
    sessionSeq += 1;
    const id = `term-${sessionSeq}`;
    const rt: Runtime = {
      terminalId: null,
      cursor: 0,
      idle: 0,
      timer: undefined,
      pumping: false,
      disposed: false,
      writes: Promise.resolve(),
      pendingInput: '',
      openedAt: Date.now(),
      lastSize: null,
    };
    runtimes.set(id, rt);
    let screen: TerminalScreen;
    try {
      screen = await createScreen({
        theme: readTerminalTheme(),
        font: readTerminalFont(),
        openLink: options.openLink,
      });
    } catch {
      runtimes.delete(id);
      setError('open_failed');
      return null;
    }
    screen.onData((data) => sendTo(id, applyModifiers(data, consumeMods())));
    batch(() => {
      setSessions((prev) => [...prev, { id, profile, screen, exited: false, exitCode: null }]);
      setActiveId(id);
    });
    // Let the view attach and fit the new screen, so the shell starts at the real grid size.
    await nextFrame();
    const size = screen.fit() ?? DEFAULT_SIZE;
    try {
      const distro = options.distro?.();
      const requested = terminalProfileIdSchema.safeParse(profile);
      const opened = await options.ipc.openTerminal({
        ...(cwd ? { worktreeRoot: cwd } : {}),
        cols: Math.max(20, Math.min(400, size.cols)),
        rows: Math.max(5, Math.min(120, size.rows)),
        ...(distro ? { distro } : {}),
        ...(requested.success ? { profile: requested.data } : {}),
      });
      if (rt.disposed) {
        void options.ipc.closeTerminal(opened.terminalId).catch(() => undefined);
        return null;
      }
      rt.terminalId = opened.terminalId;
      rt.openedAt = Date.now();
      rt.lastSize = { cols: opened.cols, rows: opened.rows };
      patch(id, { profile: opened.profile ?? profile });
      if (rt.pendingInput) {
        const queued = rt.pendingInput;
        rt.pendingInput = '';
        sendTo(id, queued);
      }
      // The grid may have changed while the shell was starting.
      const now = screen.fit();
      if (now) resize(id, now);
      void pump(id);
      return id;
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      setError(code === 'profile_unavailable' ? 'profile_unavailable' : 'open_failed');
      await close(id, { silent: true });
      return null;
    }
  }

  /** Kills the session's shell and removes its tab. */
  async function close(id: string, opts: { silent?: boolean } = {}): Promise<void> {
    const rt = runtimes.get(id);
    const list = sessions();
    const index = list.findIndex((s) => s.id === id);
    if (index < 0) return;
    const session = list[index];
    if (rt) {
      rt.disposed = true;
      stopTimer(rt);
      runtimes.delete(id);
      if (rt.terminalId) void options.ipc.closeTerminal(rt.terminalId).catch(() => undefined);
    }
    const remaining = list.filter((s) => s.id !== id);
    batch(() => {
      setSessions(remaining);
      if (activeId() === id) {
        const neighbour = remaining[Math.min(index, remaining.length - 1)];
        setActiveId(neighbour?.id ?? null);
      }
    });
    session?.screen.dispose();
    if (remaining.length === 0 && !opts.silent) options.onEmpty?.();
  }

  const active = (): TerminalSession | undefined => sessions().find((s) => s.id === activeId());

  return {
    sessions,
    activeId,
    active,
    error,
    profiles,
    keyRowVisible,
    asideWidth,
    modifiers: mods,
    select(id: string): void {
      if (sessions().some((s) => s.id === id)) setActiveId(id);
      active()?.screen.focus();
    },
    create,
    close,
    refreshProfiles,
    clear(): void {
      active()?.screen.clear();
    },
    /** Recent plain-text scrollback of the active session ('' when none or unsupported). */
    activeScrollback(maxLines = 400): string {
      return active()?.screen.readScrollback?.(maxLines) ?? '';
    },
    /** Sends a key-row key to the active session (consuming armed modifiers). */
    sendKey(key: Parameters<typeof keySequence>[0]): void {
      const s = active();
      if (!s) return;
      sendTo(s.id, keySequence(key, consumeMods()));
      s.screen.focus();
    },
    /** Sends raw input (e.g. ^C) to the active session. */
    sendInput(data: string): void {
      const s = active();
      if (!s) return;
      sendTo(s.id, data);
      s.screen.focus();
    },
    toggleModifier(mod: TerminalModifier): void {
      setMods((prev) => ({ ...prev, [mod]: !prev[mod] }));
      active()?.screen.focus();
    },
    setKeyRowVisible(visible: boolean): void {
      setKeyRowVisibleSignal(visible);
      storage?.setItem(KEY_ROW_PREF, String(visible));
    },
    setAsideWidth(width: number, commit: boolean): void {
      setAsideWidthSignal(width);
      if (commit) storage?.setItem(ASIDE_WIDTH_PREF, String(Math.round(width)));
    },
    /** Called by the view when the visible grid changed size. */
    fitActive(): void {
      const s = active();
      if (!s) return;
      const size = s.screen.fit();
      if (size) resize(s.id, size);
    },
    dispose(): void {
      stopThemeObserver();
      for (const s of sessions()) void close(s.id, { silent: true });
    },
  };
}

export type TerminalSessions = ReturnType<typeof createTerminalSessions>;
