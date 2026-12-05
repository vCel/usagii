/** The subset of xterm's `ITheme` usagii drives from CSS tokens. */
export interface TerminalTheme {
  readonly background: string;
  readonly foreground: string;
  readonly cursor: string;
  readonly cursorAccent: string;
  readonly selectionBackground: string;
  readonly selectionInactiveBackground: string;
  readonly scrollbarSliderBackground: string;
  readonly scrollbarSliderHoverBackground: string;
  readonly scrollbarSliderActiveBackground: string;
  readonly black: string;
  readonly red: string;
  readonly green: string;
  readonly yellow: string;
  readonly blue: string;
  readonly magenta: string;
  readonly cyan: string;
  readonly white: string;
  readonly brightBlack: string;
  readonly brightRed: string;
  readonly brightGreen: string;
  readonly brightYellow: string;
  readonly brightBlue: string;
  readonly brightMagenta: string;
  readonly brightCyan: string;
  readonly brightWhite: string;
}

const ANSI_KEYS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

/** Font settings for the terminal, from `--ura-font-code` / `--ura-type-code`. */
export interface TerminalFont {
  readonly fontFamily: string;
  readonly fontSize: number;
}

const read = (style: CSSStyleDeclaration, name: string, fallback: string): string =>
  style.getPropertyValue(name).trim() || fallback;

/**
 * Resolves `--ura-term-*` tokens to concrete colors. `var()` references (e.g. `--ura-term-bg:
 * var(--ura-bg-canvas)`) are already resolved by `getComputedStyle` on custom properties that are registered;
 * for unregistered ones we resolve them through a probe element so xterm always gets a real color.
 */
export function readTerminalTheme(root: HTMLElement = document.documentElement): TerminalTheme {
  const style = getComputedStyle(root);
  const resolve = (name: string, fallback: string): string => {
    const raw = read(style, name, fallback);
    if (!raw.startsWith('var(')) return raw;
    const probe = document.createElement('span');
    probe.style.color = raw;
    probe.style.display = 'none';
    root.append(probe);
    const color = getComputedStyle(probe).color || fallback;
    probe.remove();
    return color;
  };
  // Fallbacks are semantic tokens, resolved through the probe, so a theme without term-* tokens still paints.
  const background = resolve('--ura-term-bg', 'var(--ura-bg-canvas)');
  const ansi = Object.fromEntries(
    ANSI_KEYS.map((key, index) => [
      key,
      resolve(`--ura-term-ansi-${index}`, 'var(--ura-fg-secondary)'),
    ]),
  ) as Record<(typeof ANSI_KEYS)[number], string>;
  const selection = resolve('--ura-term-selection', 'var(--ura-element-fill-selected)');
  const slider = resolve('--ura-term-scrollbar', 'var(--ura-element-fill-hover)');
  const sliderHover = resolve('--ura-term-scrollbar-hover', 'var(--ura-fg-muted)');
  return {
    background,
    foreground: resolve('--ura-term-fg', 'var(--ura-fg-primary)'),
    cursor: resolve('--ura-term-cursor', 'var(--ura-fg-primary)'),
    cursorAccent: background,
    selectionBackground: selection,
    // An unfocused terminal keeps its selection visible, just quieter.
    selectionInactiveBackground: resolve('--ura-element-fill-selected', selection),
    scrollbarSliderBackground: slider,
    scrollbarSliderHoverBackground: sliderHover,
    scrollbarSliderActiveBackground: sliderHover,
    ...ansi,
  };
}

export function readTerminalFont(root: HTMLElement = document.documentElement): TerminalFont {
  const style = getComputedStyle(root);
  const rawSize =
    read(style, '--ura-terminal-font-size', '') || read(style, '--ura-type-code', '14px');
  const size = Number.parseFloat(rawSize);
  return {
    fontFamily: read(style, '--ura-font-code', 'Consolas, monospace'),
    fontSize: Number.isFinite(size) && size > 0 ? size : 14,
  };
}

/**
 * Calls `onChange` whenever the theme may have changed (attributes on `<html>`: `data-mode`, `class`,
 * `style`, `data-theme`, ...). Returns a disposer.
 */
export function observeThemeChanges(onChange: () => void): () => void {
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return () => {};
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    // Let the new tokens apply before reading them.
    requestAnimationFrame(() => {
      queued = false;
      onChange();
    });
  });
  observer.observe(document.documentElement, { attributes: true });
  return () => observer.disconnect();
}
