import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { Splitter } from '../../components/primitives/Splitter';
import { sizePresence } from '../motion/presence';

export const PANE_ASIDE_DEFAULT_WIDTH_PX = 160 as const;
export const PANE_ASIDE_MIN_WIDTH_PX = 120 as const;
export const PANE_ASIDE_MAX_WIDTH_PX = 360 as const;

/** Props for {@link PaneAside}. */
export interface PaneAsideProps {
  /** The pane's main content; always fills the remaining width. */
  readonly children: JSX.Element;
  /** Content of the docked column (e.g. a `<VerticalTabList />`). */
  readonly aside: JSX.Element;
  /** Whether the column is shown. It slides in/out from the trailing edge. */
  readonly asideVisible: boolean;
  readonly widthPx?: number;
  readonly minWidthPx?: number;
  readonly maxWidthPx?: number;
  readonly resizeLabel?: string;
  readonly asideLabel?: string;
  readonly onResize?: (widthPx: number, commit: boolean) => void;
  readonly onResetWidth?: () => void;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.round(Math.min(max, Math.max(min, value)));

/**
 * @primitive PaneAside
 * @invariants
 * - Main content + one docked column on the trailing edge, inside a pane (never the app shell).
 * - The column owns the only resize divider (`<Splitter seam />`), clamped to `[min, max]` (120–360px).
 * - The flat column wrapper springs its width from the docked edge (`sizePresence`, `pane`) and
 *   emits paired layout-motion events. The resting width lives in `--ura-pane-aside-width` so
 *   motion can release its temporary inline width without discarding the configured size.
 * - Domain-free: knows nothing about what the column lists.
 * @consumers Terminal session list (`features/terminal`), future git diff file list, browser devtools aside
 */
export function PaneAside(props: PaneAsideProps): JSX.Element {
  const min = (): number => props.minWidthPx ?? PANE_ASIDE_MIN_WIDTH_PX;
  const max = (): number => props.maxWidthPx ?? PANE_ASIDE_MAX_WIDTH_PX;
  const width = (): number => clamp(props.widthPx ?? PANE_ASIDE_DEFAULT_WIDTH_PX, min(), max());
  const presence = sizePresence({ axis: 'width' });
  let rootEl: HTMLDivElement | undefined;

  return (
    <div ref={rootEl} data-pane-aside-root="true" class="flex flex-1 min-h-0 min-w-0">
      <div class="flex flex-1 min-w-0 min-h-0 flex-col">{props.children}</div>
      <Show when={props.asideVisible}>
        <Splitter
          seam
          orientation="vertical"
          ariaLabel={props.resizeLabel ?? 'Resize side list'}
          value={width()}
          min={min()}
          max={max()}
          step={16}
          // The column sits on the trailing edge: dragging left grows it.
          resolvePointerValue={(clientX) =>
            clamp((rootEl?.getBoundingClientRect().right ?? clientX) - clientX, min(), max())
          }
          onChange={(next, commit) => props.onResize?.(clamp(next, min(), max()), commit)}
          onReset={() => props.onResetWidth?.()}
        />
        <aside
          ref={presence}
          data-pane-aside="true"
          aria-label={props.asideLabel}
          class="ura-pane-aside shrink-0 min-h-0 flex flex-col overflow-hidden ura-divider-l"
          style={{ '--ura-pane-aside-width': `${width()}px` }}
        >
          {props.aside}
        </aside>
      </Show>
    </div>
  );
}
