import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, createTrackedEffect, onCleanup } from 'solid-js';
import { cn } from '../../lib/cn';

/** Props for {@link MiddleTruncate}. */
export interface MiddleTruncateProps {
  readonly text: string;
  readonly title?: string;
  readonly class?: string;
}

const ELLIPSIS = '…';

/**
 * Pure helper that keeps the leading and trailing segments of `text` separated by an ellipsis.
 * Preserves slightly more of the start (`~56%`) while keeping the distinguishing suffix intact.
 */
export function truncateMiddleText(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (maxChars <= 0 || chars.length <= maxChars) return text;
  if (maxChars === 1) return ELLIPSIS;
  const keep = maxChars - 1;
  const head = Math.ceil(keep * 0.56);
  const tail = Math.floor(keep * 0.44);
  return `${chars.slice(0, head).join('')}${ELLIPSIS}${tail > 0 ? chars.slice(chars.length - tail).join('') : ''}`;
}

/**
 * @primitive MiddleTruncate
 * @invariants
 * - Single-line (`whitespace-nowrap overflow-hidden`) text primitive that truncates the middle
 *   (`head…tail`) when the string overflows its container width, preserving both the opening words
 *   and distinguishing suffix.
 * - Uses `ResizeObserver` + binary search against live `scrollWidth` / `clientWidth` measurements;
 *   never measures or mutates outside its own inline element, and renders full `text` cleanly when
 *   unmeasured (`clientWidth === 0`, e.g. in SSR / DOM tests).
 * - Domain-free: zero `features/*`, `adapters/*`, or raw color/px literals.
 * @consumers `<VerticalTabList />` (subagent names, terminal tabs, file tabs), breadcrumb labels
 */
export function MiddleTruncate(props: MiddleTruncateProps): JSX.Element {
  let hostEl: HTMLSpanElement | undefined;
  let measureEl: HTMLSpanElement | undefined;
  const [display, setDisplay] = createSignal(props.text);

  const recompute = (): void => {
    const full = props.text;
    const host = hostEl;
    const measure = measureEl;
    if (!host || !measure) {
      setDisplay(full);
      return;
    }
    const available = host.clientWidth;
    if (available <= 0) {
      setDisplay(full);
      return;
    }
    measure.textContent = full;
    if (measure.scrollWidth <= available + 0.5) {
      setDisplay(full);
      return;
    }
    const chars = Array.from(full);
    let lo = 2;
    let hi = chars.length - 1;
    let best = truncateMiddleText(full, 2);
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const candidate = truncateMiddleText(full, mid);
      measure.textContent = candidate;
      if (measure.scrollWidth <= available + 0.5) {
        best = candidate;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    setDisplay(best);
  };

  createTrackedEffect(() => {
    // Track text changes synchronously.
    void props.text;
    recompute();
  });

  createEffect(
    () => undefined,
    () => {
      recompute();
      if (typeof ResizeObserver === 'undefined' || !hostEl) return;
      const ro = new ResizeObserver(() => recompute());
      ro.observe(hostEl);
      onCleanup(() => ro.disconnect());
    },
  );

  return (
    <span
      ref={(el) => {
        hostEl = el;
      }}
      data-middle-truncate="true"
      title={props.title ?? props.text}
      class={cn('ura-middle-truncate', props.class)}
    >
      <span class="sr-only">{props.text}</span>
      <span class="ura-middle-truncate-text" aria-hidden="true">
        {display()}
      </span>
      <span
        ref={(el) => {
          measureEl = el;
        }}
        aria-hidden="true"
        class="ura-middle-truncate-measure"
      />
    </span>
  );
}
