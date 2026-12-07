import type { TerminalFont, TerminalTheme } from './xtermTheme';

/** Grid size in character cells. */
export interface CellSize {
  readonly cols: number;
  readonly rows: number;
}

/**
 * What the terminal session store needs from a renderer. Implemented by xterm.js in the app
 * ({@link createXtermScreen}) and by a fake in tests.
 */
export interface TerminalScreen {
  /** Moves the renderer into `container` (opening it on first attach). */
  attach(container: HTMLElement): void;
  /** Fits the grid to its container; null when the container has no size (hidden). */
  fit(): CellSize | null;
  size(): CellSize;
  write(data: string): void;
  clear(): void;
  focus(): void;
  hasSelection(): boolean;
  /** Plain text of the last `maxLines` buffer lines (scrollback included), for `!terminal`. */
  readScrollback?(maxLines: number): string;
  onData(listener: (data: string) => void): void;
  setTheme(theme: TerminalTheme): void;
  setFont?(font: TerminalFont): void;
  dispose(): void;
}

export interface ScreenOptions {
  readonly theme: TerminalTheme;
  readonly font: TerminalFont;
  readonly openLink?: (url: string) => void;
  /** Return false to let the key bubble (app shortcuts) instead of reaching the shell. */
  readonly onKey?: (event: KeyboardEvent, screen: TerminalScreen) => boolean;
}

export type ScreenFactory = (options: ScreenOptions) => Promise<TerminalScreen>;

/** xterm.js-backed screen. Loaded lazily so xterm (and its CSS) only ship when a terminal opens. */
export const createXtermScreen: ScreenFactory = async (options) => {
  const [{ Terminal }, { FitAddon }, { WebLinksAddon }, { Unicode11Addon }] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/addon-web-links'),
    import('@xterm/addon-unicode11'),
    import('@xterm/xterm/css/xterm.css'),
  ]);
  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    cursorStyle: 'bar',
    cursorWidth: 2,
    // Unfocused: a hollow block, so it is obvious which terminal has the keyboard.
    cursorInactiveStyle: 'outline',
    fontFamily: options.font.fontFamily,
    fontSize: options.font.fontSize,
    fontWeight: '400',
    fontWeightBold: '600',
    lineHeight: 1.25,
    // Shell colors stay readable on both surfaces (the VS Code default).
    minimumContrastRatio: 4.5,
    scrollback: 5000,
    theme: options.theme,
    macOptionIsMeta: true,
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.loadAddon(
    new WebLinksAddon((event, uri) => {
      event.preventDefault();
      options.openLink?.(uri);
    }),
  );
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';

  const host = document.createElement('div');
  host.className = 'ura-terminal-screen';
  let opened = false;

  const screen: TerminalScreen = {
    attach(container) {
      if (host.parentElement !== container) container.append(host);
      if (!opened) {
        term.open(host);
        opened = true;
      }
    },
    fit() {
      if (!opened || host.clientWidth === 0 || host.clientHeight === 0) return null;
      const dims = fitAddon.proposeDimensions();
      if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return null;
      fitAddon.fit();
      return { cols: term.cols, rows: term.rows };
    },
    size: () => ({ cols: term.cols, rows: term.rows }),
    write: (data) => term.write(data),
    clear: () => term.clear(),
    focus: () => term.focus(),
    hasSelection: () => term.hasSelection(),
    readScrollback(maxLines) {
      const buffer = term.buffer.active;
      const lines: string[] = [];
      for (let y = Math.max(0, buffer.length - maxLines); y < buffer.length; y += 1) {
        const line = buffer.getLine(y);
        if (!line) continue;
        const text = line.translateToString(true);
        // Soft-wrapped rows continue the previous line.
        if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
        else lines.push(text);
      }
      return lines.join('\n').replace(/\s+$/, '');
    },
    onData(listener) {
      term.onData(listener);
    },
    setTheme(theme) {
      term.options.theme = theme;
    },
    setFont(font) {
      term.options.fontFamily = font.fontFamily;
      term.options.fontSize = font.fontSize;
    },
    dispose() {
      term.dispose();
      host.remove();
    },
  };

  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true;
    const mod = event.ctrlKey || event.metaKey;
    // Copy with a selection (Ctrl+C / Cmd+C); without one Ctrl+C still interrupts the shell.
    if (mod && !event.altKey && event.key.toLowerCase() === 'c' && term.hasSelection()) {
      void navigator.clipboard?.writeText(term.getSelection());
      term.clearSelection();
      event.preventDefault();
      return false;
    }
    // Paste: let the browser fire `paste` on xterm's textarea (xterm forwards it as input).
    if (mod && !event.altKey && event.key.toLowerCase() === 'v') return false;
    return options.onKey ? options.onKey(event, screen) : true;
  });

  return screen;
};
