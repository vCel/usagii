import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, onCleanup } from 'solid-js';
import { FloatingScrollbar } from '../../components/primitives/FloatingScrollbar';
import { cn } from '../../lib/cn';

/** Props for {@link SmartScrollArea}. */
export interface SmartScrollAreaProps {
  readonly class?: string;
  readonly viewportClass?: string;
  readonly viewportRef?: (el: HTMLElement) => void;
  readonly onScroll?: (event: Event) => void;
  readonly afterViewport?: JSX.Element;
  readonly watch?: () => unknown;
  readonly ariaLabel?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive SmartScrollArea
 * @invariants
 * - Wraps a native scrollable viewport with `<FloatingScrollbar />` and `.smart-scroll` edge/cursor visibility.
 * - Scrollbar thumb stays hidden when cursor is outside (`data-hovered="false"`) OR when pinned at `scrollTop <= 1` or bottom edge (`data-at-edge="true"`), unless actively dragging.
 * @consumers Main chat timeline (`Timeline.tsx`), SecondaryDrawerHost, RightSplitHost views, Settings panels
 */
export function SmartScrollArea(props: SmartScrollAreaProps): JSX.Element {
  let viewportEl: HTMLElement | undefined;
  const [hovered, setHovered] = createSignal(false);
  const [atTop, setAtTop] = createSignal(true);
  const [atBottom, setAtBottom] = createSignal(true);

  const syncEdges = (): void => {
    const el = viewportEl;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    if (maxScroll <= 1) {
      setAtTop(true);
      setAtBottom(true);
      return;
    }
    setAtTop(el.scrollTop <= 1);
    setAtBottom(el.scrollTop + el.clientHeight >= el.scrollHeight - 1);
  };

  const handleViewportScroll: JSX.EventHandler<HTMLElement, Event> = (event) => {
    syncEdges();
    props.onScroll?.(event);
  };

  createEffect(
    () => undefined,
    () => {
      const el = viewportEl;
      if (!el) return;
      syncEdges();
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(syncEdges) : undefined;
      ro?.observe(el);
      if (el.firstElementChild) ro?.observe(el.firstElementChild);
      onCleanup(() => {
        ro?.disconnect();
      });
    },
  );

  const atEdge = (): boolean => atTop() || atBottom();

  return (
    <div
      class={cn('ura-scrollbar-frame smart-scroll min-h-0 flex flex-col', props.class)}
      data-hovered={hovered() ? 'true' : 'false'}
      data-at-top={atTop() ? 'true' : 'false'}
      data-at-bottom={atBottom() ? 'true' : 'false'}
      data-at-edge={atEdge() ? 'true' : 'false'}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <section
        ref={(el) => {
          viewportEl = el;
          props.viewportRef?.(el);
        }}
        aria-label={props.ariaLabel}
        class={`ura-scrollbar-viewport flex-1 min-h-0 overflow-y-auto ${props.viewportClass ?? ''}`}
        onScroll={handleViewportScroll}
      >
        {props.children}
      </section>
      <FloatingScrollbar viewport={() => viewportEl} watch={props.watch} />
      {props.afterViewport}
    </div>
  );
}
