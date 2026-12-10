import type { JSX } from '@solidjs/web';
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  flush,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
import { isReducedMotion } from './animate';

/** Props for {@link StreamingText}. */
export interface StreamingTextProps {
  /** Full accumulated text to display. */
  readonly text: string;
  /** Whether the stream is currently active; when false, all text renders immediately. */
  readonly live: boolean;
  /** Optional class applied to the outer wrapper span. */
  readonly class?: string;
}

const TOKEN_RE = /\S+\s*|\s+/g;
const ACTIVE_WINDOW = 24;
const CALM_WORD_INTERVAL_MS = 28;

function tokenizeWords(text: string): string[] {
  if (!text) return [];
  return text.match(TOKEN_RE) ?? [text];
}

/**
 * @primitive StreamingText
 * @invariants
 * - Paces newly appended text word-by-word via `requestAnimationFrame` when `live` is true,
 *   adapting reveal rate to backlog so fast models never lag and slow models glide smoothly.
 * - Maintains a bounded sliding animation window (at most 24 active `<span>` nodes); earlier
 *   words collapse into a single committed text node with zero re-mounts or DOM bloat.
 * - Immediately reveals full plain text (zero spans, zero rAF) when `live` is false, under
 *   `prefers-reduced-motion` / `data-reduced-motion="true"`, or when `requestAnimationFrame`
 *   is unavailable.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `ThinkingBlock`; planned: `Timeline` (streaming prose), live subagent/tool summaries
 */
export function StreamingText(props: StreamingTextProps): JSX.Element {
  const tokens = createMemo(() => tokenizeWords(props.text));
  const shouldAnimate = () =>
    props.live && !isReducedMotion() && typeof requestAnimationFrame === 'function';

  // If mounted already live with initial text, start from 0 so the first burst glides in smoothly;
  // if mounted non-live (hydrated history), start fully revealed.
  const [revealedCount, setRevealedCount] = createSignal(
    untrack(() => (shouldAnimate() ? 0 : tokens().length)),
  );

  let rafId: number | undefined;
  let lastWordTime = 0;

  const stopLoop = () => {
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId);
      rafId = undefined;
    }
    lastWordTime = 0;
  };

  onCleanup(stopLoop);

  createEffect(
    () => ({ total: tokens().length, animate: shouldAnimate() }),
    ({ total, animate }) => {
      if (!animate) {
        stopLoop();
        setRevealedCount(total);
        return;
      }

      const current = untrack(revealedCount);
      if (total < current) {
        setRevealedCount(total);
        stopLoop();
        return;
      }
      if (total === current) {
        return;
      }
      if (rafId !== undefined) {
        return;
      }

      const stepFrame = (now: number) => {
        const target = untrack(() => tokens().length);
        const shown = untrack(revealedCount);
        const backlog = target - shown;
        if (backlog <= 0 || !untrack(shouldAnimate)) {
          rafId = undefined;
          if (!untrack(shouldAnimate)) flush(() => setRevealedCount(target));
          return;
        }

        if (backlog <= 6) {
          if (lastWordTime === 0 || now - lastWordTime >= CALM_WORD_INTERVAL_MS) {
            lastWordTime = now;
            flush(() => setRevealedCount(shown + 1));
          }
        } else {
          lastWordTime = now;
          const advance = Math.max(1, Math.ceil(backlog / 6));
          flush(() => setRevealedCount(Math.min(target, shown + advance)));
        }

        if (untrack(revealedCount) < target) {
          rafId = requestAnimationFrame(stepFrame);
        } else {
          rafId = undefined;
        }
      };

      rafId = requestAnimationFrame(stepFrame);
    },
  );

  const windowStart = createMemo(() => Math.max(0, revealedCount() - ACTIVE_WINDOW));
  const committedPrefix = createMemo(() => {
    const start = windowStart();
    if (start <= 0) return '';
    return tokens().slice(0, start).join('');
  });
  const activeIndices = createMemo(() => {
    const start = windowStart();
    const end = revealedCount();
    const out: number[] = [];
    for (let i = start; i < end; i += 1) {
      out.push(i);
    }
    return out;
  });

  return (
    <span class={props.class} data-streaming-text={shouldAnimate() ? 'live' : 'settled'}>
      <Show when={shouldAnimate()} fallback={props.text}>
        {committedPrefix()}
        <For each={activeIndices()}>
          {(index) => <span class="ura-stream-token">{tokens()[index] ?? ''}</span>}
        </For>
      </Show>
    </span>
  );
}
