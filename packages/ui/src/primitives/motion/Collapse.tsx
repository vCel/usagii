import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, omit, onCleanup, Show, untrack } from 'solid-js';
import { isInstantMotion, trackLayoutMotion } from './animate';
import { motionTimeScale, SPRING_PRESETS, type SpringPresetName } from './springs';

/** Props for {@link Collapse}. */
export interface CollapseProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, 'hidden'> {
  readonly open: boolean;
  readonly spring?: SpringPresetName;
  /** Fade the content with the height (default true). */
  readonly fade?: boolean;
  /** When true, children are not mounted until the first time `open` becomes true. */
  readonly lazy?: boolean;
  /** Called when an open/close transition settles (immediately when reduced-motion / no WAAPI). */
  readonly onSettled?: (open: boolean) => void;
  readonly children?: JSX.Element;
}

// Smooth decelerating curve for inline accordions and tool drawers. Custom WAAPI easing cannot read
// CSS variables, so the authored value lives here and is shared with bespoke accordion animations.
export const ACCORDION_EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';
export const ACCORDION_OPEN_DURATION_MS = 480;
export const ACCORDION_CLOSE_DURATION_MS = 360;
export const ACCORDION_MIN_DURATION_MS = ACCORDION_OPEN_DURATION_MS;

function msForOpen(preset: SpringPresetName): number {
  return (
    Math.max(ACCORDION_OPEN_DURATION_MS, Math.round(SPRING_PRESETS[preset].visualDuration * 1000)) *
    motionTimeScale()
  );
}

function msForClose(): number {
  return ACCORDION_CLOSE_DURATION_MS * motionTimeScale();
}

/**
 * @primitive Collapse
 * @invariants
 * - Children stay mounted by default; when `lazy` is true, children mount on first open and stay mounted for smooth close transitions. Closed state is the `hidden` attribute (so a11y/tests see the same contract as before).
 * - Height animates via native WAAPI from the current visual height to `scrollHeight` / `0`; re-toggling
 *   mid-flight retargets from where it is (the in-flight animation is cancelled after reading geometry).
 * - Resting state has no inline height (content can grow freely while open).
 * - Reduced motion / no WAAPI: toggles `hidden` instantly (settles at 0ms, onSettled fires immediately).
 * @consumers `CollapsibleCard`, `ThinkingBlock`, Inspector accordion, `ThreadSidebar` groups
 */
export function Collapse(props: CollapseProps): JSX.Element {
  const rest = omit(props, 'open', 'spring', 'fade', 'lazy', 'onSettled', 'children', 'ref');
  const [hasOpened, setHasOpened] = createSignal(untrack(() => Boolean(props.open)));
  let el: HTMLDivElement | undefined;
  let running: Animation | undefined;
  // Height changes shift layout, so native overlays (WebView2 panes) get paired layout-motion events.
  let endLayoutMotion: (() => void) | undefined;
  const finishLayoutMotion = (): void => {
    endLayoutMotion?.();
    endLayoutMotion = undefined;
  };

  onCleanup(() => {
    if (running) {
      running.cancel();
      running = undefined;
    }
    finishLayoutMotion();
    if (el) {
      el.style.removeProperty('height');
      el.style.removeProperty('opacity');
      el.style.removeProperty('overflow');
    }
  });

  // Memo: only a real open/closed flip animates (a parent re-evaluating `open` to the same value must not).
  const isOpen = createMemo(() => Boolean(props.open));
  let initialized = false;
  createEffect(isOpen, (open) => {
    if (open && !untrack(hasOpened)) {
      setHasOpened(true);
    }
    if (!initialized) {
      initialized = true;
      return;
    }
    if (!el) return;
    const node = el;
    const fade = props.fade !== false;

    // Read the current visual height and opacity BEFORE cancelling so a mid-flight retoggle is seamless.
    const from = node.hidden ? 0 : node.getBoundingClientRect().height;
    const computedOpacity =
      typeof getComputedStyle === 'function'
        ? Number.parseFloat(getComputedStyle(node).opacity)
        : NaN;
    const fromOpacity = node.hidden
      ? fade
        ? 0
        : 1
      : Number.isFinite(computedOpacity)
        ? computedOpacity
        : 1;
    if (running) {
      running.cancel();
      running = undefined;
    }
    finishLayoutMotion();
    const startHeight = from;

    if (typeof node.animate !== 'function' || isInstantMotion()) {
      node.hidden = !open;
      node.style.removeProperty('height');
      node.style.removeProperty('opacity');
      node.style.removeProperty('overflow');
      props.onSettled?.(open);
      return;
    }

    node.hidden = false;
    node.style.overflow = 'hidden';

    let endHeight = 0;
    if (open) {
      node.style.height = 'auto';
      endHeight = node.scrollHeight;
    }
    node.style.height = `${startHeight}px`;

    if (startHeight === endHeight) {
      if (!open) node.hidden = true;
      node.style.removeProperty('height');
      node.style.removeProperty('opacity');
      node.style.removeProperty('overflow');
      props.onSettled?.(open);
      return;
    }

    const animation = open
      ? node.animate(
          [
            { height: `${startHeight}px`, opacity: String(fromOpacity) },
            { height: `${endHeight}px`, opacity: '1' },
          ],
          {
            duration: msForOpen(props.spring ?? 'expand'),
            easing: ACCORDION_EASE,
            fill: 'forwards',
          },
        )
      : node.animate(
          [
            { height: `${startHeight}px`, opacity: String(fromOpacity) },
            { height: '0px', opacity: fade ? '0' : '1' },
          ],
          {
            duration: msForClose(),
            easing: ACCORDION_EASE,
            fill: 'forwards',
          },
        );
    running = animation;
    endLayoutMotion = trackLayoutMotion();

    void animation.finished
      .then(() => {
        if (running !== animation) return;
        if (!open) node.hidden = true;
        node.style.removeProperty('height');
        node.style.removeProperty('opacity');
        node.style.removeProperty('overflow');
        animation.cancel();
        running = undefined;
        finishLayoutMotion();
        props.onSettled?.(open);
      })
      .catch(() => {
        // Cancelled from outside: nothing else will close the span.
        if (running === animation) {
          running = undefined;
          finishLayoutMotion();
        }
      });
  });

  return (
    <div
      {...rest}
      ref={(node) => {
        el = node;
        // Set initial hidden imperatively so Solid's spread() never overwrites it on reactive updates.
        node.hidden = !untrack(isOpen);
        if (typeof props.ref === 'function') (props.ref as (n: HTMLDivElement) => void)(node);
      }}
      data-collapse-open={isOpen() ? 'true' : 'false'}
    >
      <Show when={!props.lazy || isOpen() || hasOpened()}>{props.children}</Show>
    </div>
  );
}
