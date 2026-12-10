import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { cn } from '../../lib/cn';

/**
 * Resolved CSS colour strings painted by {@link ThemeSwatchPreview}. Structural on purpose: the primitive
 * knows nothing about theme snapshots or built-in theme ids.
 */
export interface SwatchPalette {
  readonly shell: string;
  readonly canvas: string;
  readonly surface: string;
  readonly border: string;
  readonly fg: string;
  readonly fgMuted: string;
  readonly accent: string;
  readonly accentFg: string;
}

/** Props for {@link ThemeSwatchPreview}. */
export interface ThemeSwatchPreviewProps {
  readonly palette: SwatchPalette | null;
  /** `icon`: compact square emblem; `compact`: short strip for dense grids; `card` / `hero`: app mockup. */
  readonly size?: 'icon' | 'compact' | 'card' | 'hero';
  readonly label?: string;
  /** Short mono tag in the top-right corner (e.g. where the theme comes from); shown in every size. */
  readonly tag?: string;
  readonly class?: string;
}

/**
 * @primitive ThemeSwatchPreview
 * @invariants
 * - Miniature app mockup (shell rail, elevated canvas with sidebar, chat line, bubble and accent pill) painted only from
 *   the supplied palette, which reaches CSS as `--sw-*` custom properties; no colour literal lives in the TSX or CSS.
 * - `size`: `icon` is a compact square theme badge (accent pill over muted bar); `compact` is a short strip for dense
 *   grids; `card` and `hero` draw the app mockup. An optional `tag` sits in the top-right corner in every size,
 *   placeholder included.
 * - `palette === null` renders a neutral dashed placeholder with no mockup and no colours.
 * - Decorative (`aria-hidden`) unless `label` is set, which makes it a named `role="img"`.
 * - Zero `features/*`, `adapters/*` or domain-schema imports (`SwatchPalette` is structural, not `ThemeSnapshot`).
 * @consumers Appearance theme cards and the theme hero preview
 */
export function ThemeSwatchPreview(props: ThemeSwatchPreviewProps): JSX.Element {
  const size = (): 'icon' | 'compact' | 'card' | 'hero' => props.size ?? 'card';
  const isLabelled = (): boolean => props.label !== undefined && props.label.length > 0;

  const paletteStyle = (): JSX.CSSProperties | undefined => {
    const palette = props.palette;
    if (palette === null) {
      return undefined;
    }
    return {
      '--sw-shell': palette.shell,
      '--sw-canvas': palette.canvas,
      '--sw-surface': palette.surface,
      '--sw-border': palette.border,
      '--sw-fg': palette.fg,
      '--sw-fg-muted': palette.fgMuted,
      '--sw-accent': palette.accent,
      '--sw-accent-fg': palette.accentFg,
    } as JSX.CSSProperties;
  };

  return (
    <div
      class={cn('ura-swatch', props.class)}
      data-size={size()}
      data-empty={props.palette === null ? 'true' : undefined}
      {...(isLabelled()
        ? { role: 'img' as const, 'aria-label': props.label }
        : { 'aria-hidden': 'true' as const })}
      style={paletteStyle()}
    >
      <Show when={props.tag}>{(tag) => <span class="ura-swatch-tag">{tag()}</span>}</Show>
      <Show when={props.palette !== null && size() === 'icon'}>
        <div class="ura-swatch-icon">
          <span class="ura-swatch-icon-accent" />
          <span class="ura-swatch-icon-bar" />
        </div>
      </Show>
      <Show when={props.palette !== null && size() === 'compact'}>
        <div class="ura-swatch-compact">
          <span class="ura-swatch-compact-accent" />
          <span class="ura-swatch-compact-row">
            <span class="ura-swatch-compact-line" />
          </span>
        </div>
      </Show>
      <Show when={props.palette !== null && size() !== 'compact' && size() !== 'icon'}>
        <div class="ura-swatch-rail">
          <span class="ura-swatch-rail-dot ura-swatch-rail-dot-accent" />
          <span class="ura-swatch-rail-dot" />
          <span class="ura-swatch-rail-dot" />
        </div>
        <div class="ura-swatch-canvas">
          <div class="ura-swatch-sidebar">
            <span class="ura-swatch-line ura-swatch-line-muted" />
            <span class="ura-swatch-line ura-swatch-line-muted ura-swatch-line-short" />
            <span class="ura-swatch-line ura-swatch-line-muted" />
          </div>
          <div class="ura-swatch-main">
            <span class="ura-swatch-line ura-swatch-line-fg" />
            <span class="ura-swatch-bubble" />
            <span class="ura-swatch-pill">
              <span class="ura-swatch-dot" />
            </span>
          </div>
        </div>
      </Show>
    </div>
  );
}
