import type { ThemeColorMap } from '@usagii/shared';
import type { SwatchPalette } from '../primitives/display';

/**
 * Maps a theme's colour tokens onto the eight colours a {@link SwatchPalette} paints, so the Appearance panel can
 * preview built-in and imported themes without applying them. Pure; the primitive never sees theme types.
 */
export function themePalette(tokens: ThemeColorMap): SwatchPalette {
  return {
    shell: tokens['--ura-bg-subtle'],
    canvas: tokens['--ura-bg-canvas'],
    surface: tokens['--ura-bg-surface'],
    border: tokens['--ura-border-subtle'],
    fg: tokens['--ura-fg-primary'],
    fgMuted: tokens['--ura-fg-muted'],
    accent: tokens['--ura-accent-solid'],
    accentFg: tokens['--ura-accent-on-solid'],
  };
}
