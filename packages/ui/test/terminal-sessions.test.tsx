import { describe, expect, test } from 'bun:test';
import { fireEvent, render, waitFor } from '@solidjs/testing-library';
import { createRoot } from 'solid-js';
import type { TerminalScreen } from '../src/features/terminal/screen';
import {
  TerminalHeaderActions,
  type TerminalTranslate,
} from '../src/features/terminal/TerminalView';
import {
  applyModifiers,
  createTerminalSessions,
  keySequence,
} from '../src/features/terminal/terminalSessions';
import type { PayloadOf } from '../src/lib/engine-ipc';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { PaneAside } from '../src/primitives/split-pane/PaneAside';
import { VerticalTabList } from '../src/primitives/tabs/VerticalTabList';
import {
  createTerminalProfileRegistry,
  type TerminalProfileRegistry,
} from '../src/registries/terminalProfileRegistry';

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function fakeScreen() {
  const written: string[] = [];
  let listener: ((d: string) => void) | null = null;
  const screen: TerminalScreen & { written: string[]; type(d: string): void; disposed: boolean } = {
    written,
    disposed: false,
    attach() {},
    fit: () => ({ cols: 90, rows: 20 }),
    size: () => ({ cols: 90, rows: 20 }),
    write: (d) => written.push(d),
    clear() {},
    focus() {},
    hasSelection: () => false,
    onData(l) {
      listener = l;
    },
    setTheme() {},
    dispose() {
      screen.disposed = true;
    },
    type(d) {
      listener?.(d);
    },
  };
  return screen;
}

/** In-memory engine: one output buffer per PTY, exit on demand. */
function fakeIpc() {
  const ptys = new Map<string, { out: string; exited: boolean; code: number | null }>();
  const calls: string[] = [];
  let seq = 0;
  return {
    calls,
    ptys,
    ipc: {
      async openTerminal(input: { cols: number; rows: number; profile?: string }) {
        seq += 1;
        const terminalId = `pty-${seq}`;
        ptys.set(terminalId, { out: 'PS> ', exited: false, code: null });
        calls.push(`open ${input.profile ?? 'default'} ${input.cols}x${input.rows}`);
        return {
          terminalId,
          envKind: 'windows' as const,
          cols: input.cols,
          rows: input.rows,
          profile: (input.profile ?? 'powershell') as 'powershell',
        };
      },
      async writeTerminal(terminalId: string, data: string) {
        calls.push(`write ${JSON.stringify(data)}`);
        const p = ptys.get(terminalId);
        if (p) p.out += data;
        return { terminalId, ok: true };
      },
      async resizeTerminal(terminalId: string, cols: number, rows: number) {
        calls.push(`resize ${cols}x${rows}`);
        return { terminalId, ok: true };
      },
      async readTerminal(terminalId: string, afterByte: number) {
        const p = ptys.get(terminalId);
        if (!p) throw new Error('terminal_not_found');
        const data = p.out.slice(afterByte);
        return {
          terminalId,
          startByte: afterByte,
          nextByte: p.out.length,
          data,
          exited: p.exited,
          exitCode: p.code,
        };
      },
      async closeTerminal(terminalId: string) {
        calls.push(`close ${terminalId}`);
        ptys.delete(terminalId);
        return { terminalId, ok: true };
      },
      async listTerminalProfiles(): Promise<PayloadOf<'terminal.profiles.result'>> {
        return {
          available: ['powershell', 'cmd'],
          defaultProfile: 'powershell',
        };
      },
    },
  };
}

describe('terminal sessions', () => {
  test('modifier encoding: Ctrl maps letters to control codes, Alt prefixes ESC, arrows carry xterm params', () => {
    expect(applyModifiers('c', { ctrl: true, alt: false })).toBe('\x03');
    expect(applyModifiers('C', { ctrl: true, alt: false })).toBe('\x03');
    expect(applyModifiers('b', { ctrl: false, alt: true })).toBe('\x1bb');
    expect(applyModifiers('paste', { ctrl: true, alt: false })).toBe('paste');
    expect(keySequence('up', { ctrl: false, alt: false })).toBe('\x1b[A');
    expect(keySequence('left', { ctrl: true, alt: false })).toBe('\x1b[1;5D');
    expect(keySequence('esc', { ctrl: false, alt: false })).toBe('\x1b');
  });

  test('opens at the fitted size, streams output, keeps writes ordered, and closes on exit', async () => {
    const engine = fakeIpc();
    const screens: ReturnType<typeof fakeScreen>[] = [];
    let emptied = 0;
    await createRoot(async (dispose) => {
      const s = createTerminalSessions({
        ipc: engine.ipc,
        available: () => true,
        cwd: () => 'C:\\repo',
        createScreen: async () => {
          const screen = fakeScreen();
          screens.push(screen);
          return screen;
        },
        onEmpty: () => {
          emptied += 1;
        },
        storage: null,
      });
      const id = await s.create(null);
      expect(id).not.toBeNull();
      expect(engine.calls[0]).toBe('open default 90x20');
      // The engine reported the resolved profile.
      expect(s.sessions()[0]?.profile).toBe('powershell');
      await wait(30);
      expect(screens[0]?.written.join('')).toContain('PS> ');

      // Sticky Ctrl applies to the next keystroke only.
      s.toggleModifier('ctrl');
      screens[0]?.type('c');
      screens[0]?.type('l');
      screens[0]?.type('s');
      await wait(40);
      const writes = engine.calls.filter((c) => c.startsWith('write'));
      expect(writes).toEqual(['write "\\u0003"', 'write "l"', 'write "s"']);

      // A second session shows up in the list and becomes active.
      await s.create('cmd');
      expect(s.sessions().length).toBe(2);
      expect(s.activeId()).toBe(s.sessions()[1]?.id ?? null);
      expect(engine.calls).toContain('open cmd 90x20');

      // Typing `exit` long after start: the tab closes like VS Code; the neighbour becomes active.
      const second = engine.ptys.get('pty-2');
      if (second) {
        second.exited = true;
        second.code = 0;
      }
      await wait(200);
      expect(s.sessions().length).toBe(1);
      expect(screens[1]?.disposed).toBe(true);
      expect(emptied).toBe(0);

      await s.close(s.sessions()[0]?.id ?? '');
      expect(emptied).toBe(1);
      expect(engine.calls).toContain('close pty-1');
      s.dispose();
      dispose();
    });
  });

  test('a terminal font change refits the grid and resizes the PTY', async () => {
    const engine = fakeIpc();
    const style = document.documentElement.style;
    const property = '--ura-terminal-font-size';
    const previous = style.getPropertyValue(property);
    style.setProperty(property, '14px');
    let fontSize = 14;
    let grid = { cols: 90, rows: 20 };
    const s = createTerminalSessions({
      ipc: engine.ipc,
      available: () => true,
      cwd: () => null,
      createScreen: async ({ font }) => {
        fontSize = font.fontSize;
        return {
          ...fakeScreen(),
          setFont: (font) => {
            fontSize = font.fontSize;
          },
          fit: () => {
            grid = fontSize === 18 ? { cols: 70, rows: 15 } : { cols: 90, rows: 20 };
            return grid;
          },
        };
      },
      storage: null,
    });
    try {
      expect(await s.create()).not.toBeNull();
      expect(engine.calls).toEqual(['open default 90x20']);
      style.setProperty(property, '18px');
      await waitFor(() => expect(fontSize).toBe(18));
      await waitFor(() =>
        expect({ grid, calls: engine.calls }).toEqual({
          grid: { cols: 70, rows: 15 },
          calls: ['open default 90x20', 'resize 70x15'],
        }),
      );
    } finally {
      s.dispose();
      if (previous) style.setProperty(property, previous);
      else style.removeProperty(property);
    }
  });

  test('a shell that fails right away keeps its tab and says why', async () => {
    const engine = fakeIpc();
    const screen = fakeScreen();
    await createRoot(async (dispose) => {
      const s = createTerminalSessions({
        ipc: {
          ...engine.ipc,
          async readTerminal(terminalId: string) {
            return { terminalId, startByte: 0, nextByte: 0, data: '', exited: true, exitCode: 1 };
          },
        },
        available: () => true,
        cwd: () => 'C:\\repo',
        createScreen: async () => screen,
        storage: null,
      });
      await s.create(null);
      await wait(30);
      expect(s.sessions()[0]?.exited).toBe(true);
      expect(screen.written.join('')).toContain('exited with code 1');
      s.dispose();
      dispose();
    });
  });

  test('without an engine it explains; without a project it opens in the home folder', async () => {
    const engine = fakeIpc();
    const opened: unknown[] = [];
    await createRoot(async (dispose) => {
      const [available, setAvailable] = createSignal(false);
      const s = createTerminalSessions({
        ipc: {
          ...engine.ipc,
          async openTerminal(input: { cols: number; rows: number; worktreeRoot?: string }) {
            opened.push(input.worktreeRoot);
            return engine.ipc.openTerminal(input);
          },
        },
        available,
        cwd: () => null,
        createScreen: async () => fakeScreen(),
        storage: null,
      });
      expect(await s.create(null)).toBeNull();
      expect(s.error()).toBe('unavailable');
      setAvailable(true);
      expect(await s.create(null)).not.toBeNull();
      expect(s.error()).toBeNull();
      // No worktreeRoot sent: the engine picks the home folder.
      expect(opened).toEqual([undefined]);
      s.dispose();
      dispose();
    });
  });
});

describe('TerminalHeaderActions', () => {
  const t: TerminalTranslate = (key) => key;

  const registry = (): TerminalProfileRegistry =>
    createTerminalProfileRegistry([
      { id: 'powershell', label: 'PowerShell' },
      { id: 'cmd', label: 'Command Prompt' },
      { id: 'wsl', label: 'WSL' },
    ]);

  test('falls back to the static profile registry so the chevron stays when the probe returns nothing', async () => {
    const engine = fakeIpc();
    engine.ipc.listTerminalProfiles = async (): Promise<PayloadOf<'terminal.profiles.result'>> => ({
      available: [],
      defaultProfile: null,
    });
    const s = createTerminalSessions({
      ipc: engine.ipc,
      available: () => true,
      cwd: () => null,
      createScreen: async () => fakeScreen(),
      storage: null,
    });
    await s.refreshProfiles();
    const view = render(() => <TerminalHeaderActions sessions={s} profiles={registry()} t={t} />);
    try {
      // The profile chevron next to "+" survives an empty probe.
      const chevron = view.getByRole('button', { name: 'terminal.pickProfile' });
      expect(chevron).toBeTruthy();
      fireEvent.click(chevron);
      const labels = view
        .getAllByRole('menuitem')
        .map((el) => el.querySelector('span.truncate')?.textContent);
      expect(labels).toEqual(['PowerShell', 'Command Prompt', 'WSL']);
    } finally {
      s.dispose();
      view.unmount();
    }
  });

  test('uses only the probed profiles when the engine reports them', async () => {
    const engine = fakeIpc(); // lists powershell + cmd, default powershell
    const s = createTerminalSessions({
      ipc: engine.ipc,
      available: () => true,
      cwd: () => null,
      createScreen: async () => fakeScreen(),
      storage: null,
    });
    await s.refreshProfiles();
    const view = render(() => <TerminalHeaderActions sessions={s} profiles={registry()} t={t} />);
    try {
      fireEvent.click(view.getByRole('button', { name: 'terminal.pickProfile' }));
      const items = view.getAllByRole('menuitem');
      const labels = items.map((el) => el.querySelector('span.truncate')?.textContent);
      expect(labels).toEqual(['PowerShell', 'Command Prompt']);
      // The probed default is tagged; the unprobed registry entry (`wsl`) is not offered.
      expect(items[0]?.textContent).toContain('terminal.defaultTag');
      expect(view.queryByText('WSL')).toBeNull();
    } finally {
      s.dispose();
      view.unmount();
    }
  });
});

describe('VerticalTabList', () => {
  test('roving focus with arrows selects, Delete closes, only the active row is tabbable', () => {
    const [active, setActive] = createSignal<string | null>('a');
    const closed: string[] = [];
    const view = render(() => (
      <VerticalTabList
        ariaLabel="Sessions"
        items={[
          { id: 'a', label: 'pwsh' },
          { id: 'b', label: 'cmd' },
        ]}
        activeId={active()}
        onSelect={setActive}
        onClose={(id) => closed.push(id)}
      />
    ));
    const tabs = view.getAllByRole('tab');
    expect(view.getByRole('tablist').getAttribute('aria-orientation')).toBe('vertical');
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1]);
    fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'ArrowDown' });
    expect(active()).toBe('b');
    fireEvent.keyDown(tabs[1] as HTMLElement, { key: 'Delete' });
    expect(closed).toEqual(['b']);
    view.unmount();
  });
});

describe('PaneAside', () => {
  test('mounts the docked column with its own divider and keeps resting width separate from motion', () => {
    const [visible, setVisible] = createSignal(false);
    const [width, setWidth] = createSignal(1000);
    const view = render(() => (
      <PaneAside asideVisible={visible()} aside={<span>list</span>} widthPx={width()}>
        <span>main</span>
      </PaneAside>
    ));
    expect(view.container.querySelector('[data-pane-aside]')).toBeNull();
    setVisible(true);
    const aside = view.container.querySelector<HTMLElement>('[data-pane-aside]');
    expect(aside).toBeTruthy();
    expect(aside?.style.getPropertyValue('--ura-pane-aside-width')).toBe('360px');
    expect(aside?.style.width).toBe('');
    setWidth(212);
    expect(aside?.style.getPropertyValue('--ura-pane-aside-width')).toBe('212px');
    expect(aside?.style.width).toBe('');
    expect(view.container.querySelector('hr[aria-orientation="vertical"]')).toBeTruthy();
    view.unmount();
  });
});
