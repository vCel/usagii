import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';

/** Props for {@link StickyActionBar}. */
export interface StickyActionBarProps {
  /** Whether the sticky floating pill bar is rendered. */
  readonly visible: boolean;
  /** Short status copy on the left (e.g. "Unsaved changes" or "2 review comments"). */
  readonly label: string;
  /** Accessible landmark label; defaults to {@link label}. */
  readonly ariaLabel?: string;
  /** Leading accent status dot (defaults to `true`). */
  readonly showDot?: boolean;
  /** Hug content width (`width: fit-content`) instead of filling up to 640px. */
  readonly compact?: boolean;
  /** Trailing action controls (e.g. Discard/Save or Clear/Send pills). */
  readonly actions: JSX.Element;
}

/**
 * @primitive StickyActionBar
 * @invariants
 * - Generic sticky bottom frosted pill bar inside a scrolling body (`position: sticky`, never
 *   `position: fixed; inset: 0`), so actions stay reachable without stealing viewport layout or
 *   clipping over modals.
 * - Uses Usagii glass surface tokens (`--ura-glass-floating-bg`, `--ura-radius-pill`) and enters
 *   via `--ura-ease-spring-soft` (0ms under reduced motion).
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers `<StickySaveBar />`, `<DiffCommentBar />` (`DiffWalkthroughPane`), planned bulk-action toolbars
 */
export function StickyActionBar(props: StickyActionBarProps): JSX.Element {
  const showDot = (): boolean => props.showDot ?? true;

  return (
    <Show when={props.visible}>
      <section class="ura-sticky-save-wrap" aria-label={props.ariaLabel ?? props.label}>
        <div
          class={
            props.compact ? 'ura-sticky-save-bar ura-sticky-action-compact' : 'ura-sticky-save-bar'
          }
        >
          <span class="ura-sticky-save-status">
            <Show when={showDot()}>
              <span class="ura-sticky-save-dot" aria-hidden="true" />
            </Show>
            <span class="ura-sticky-save-label">{props.label}</span>
          </span>
          <span class="ura-sticky-save-actions">{props.actions}</span>
        </div>
      </section>
    </Show>
  );
}
