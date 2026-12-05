import { spring } from 'motion';

/**
 * Named spring presets: the single source of truth for physical motion in usagii.
 *
 * `visualDuration` (seconds) is when the spring visually reaches its target; `bounce` is overshoot (0 = none).
 * Mirrored as CSS easings (`--ura-spring-*`) by {@link installSpringTokens} so CSS transitions and
 * motion/mini animations share one curve per preset.
 */
export const SPRING_PRESETS = {
  // Work-serious surfaces paired with Expressive (1.25x) pacing and tactile overshoot on direct controls.
  snappy: { visualDuration: 0.22, bounce: 0.14 },
  popover: { visualDuration: 0.3, bounce: 0.18 },
  soft: { visualDuration: 0.3, bounce: 0.08 },
  pane: { visualDuration: 0.38, bounce: 0 },
  expand: { visualDuration: 0.34, bounce: 0 },
  exit: { visualDuration: 0.24, bounce: 0 },
} as const;

export type SpringPresetName = keyof typeof SPRING_PRESETS;

/**
 * Dev-only time dilation for inspecting motion (`?motionScale=20` in a dev build). Always 1 in production.
 */
export function motionTimeScale(): number {
  if (!import.meta.env?.DEV || typeof location === 'undefined') return 1;
  const raw = Number(new URLSearchParams(location.search).get('motionScale'));
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/** motion/mini transition options for a preset. */
export function springTransition(name: SpringPresetName): {
  type: typeof spring;
  visualDuration: number;
  bounce: number;
} {
  const preset = SPRING_PRESETS[name];
  return {
    type: spring,
    visualDuration: preset.visualDuration * motionTimeScale(),
    bounce: preset.bounce,
  };
}

/** CSS `<duration> linear(...)` shorthand for a preset, e.g. `550ms linear(0, 0.11, ...)`. */
export function springCss(name: SpringPresetName): string {
  const preset = SPRING_PRESETS[name];
  return String(spring(preset.visualDuration * motionTimeScale(), preset.bounce));
}

/**
 * Publishes `--ura-spring-<name>` (easing) and `--ura-spring-<name>-duration` on `root` so CSS can
 * consume the exact same springs, e.g. `transition: transform var(--ura-spring-snappy-duration) var(--ura-spring-snappy)`.
 */
export function installSpringTokens(root: HTMLElement = document.documentElement): void {
  for (const name of Object.keys(SPRING_PRESETS) as SpringPresetName[]) {
    const css = springCss(name);
    const split = css.indexOf(' ');
    if (split <= 0) continue;
    root.style.setProperty(`--ura-spring-${name}-duration`, css.slice(0, split));
    root.style.setProperty(`--ura-spring-${name}`, css.slice(split + 1));
  }
}
