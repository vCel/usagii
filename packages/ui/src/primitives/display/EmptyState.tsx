import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { cn } from '../../lib/cn';

/** Props for {@link EmptyState}. */
export interface EmptyStateProps {
  /** Optional leading icon rendered inside a subtle rounded well. */
  readonly icon?: JSX.Element;
  /** Concise heading describing the empty state. */
  readonly title?: JSX.Element;
  /** Calm supporting message or guidance. */
  readonly description: JSX.Element;
  /** Optional action control (e.g. primary/secondary pill button). */
  readonly action?: JSX.Element;
  /** Compact mode for inline panels or narrow drawers. */
  readonly compact?: boolean;
  readonly class?: string;
}

/**
 * @primitive EmptyState
 * @invariants
 * - Centered, calm Apple-style empty state replacing ad-hoc top-pinned empty boxes.
 * - Uses semantic `--ura-*` tokens only (`.ura-empty-state*` classes in `index.css`); zero raw hex/px literals or domain imports.
 * - Renders an optional `40×40px` rounded icon well, concise title, constrained description, and optional action slot.
 * @consumers `GitWorkspace`, `FileExplorerPane`, `DiffWalkthroughPane`, future workspace panels
 */
export function EmptyState(props: EmptyStateProps): JSX.Element {
  return (
    <div
      data-empty-state="true"
      data-compact={props.compact ? 'true' : undefined}
      class={cn('ura-empty-state', props.class)}
    >
      <Show when={props.icon}>
        {(icon) => (
          <div class="ura-empty-state-icon" aria-hidden="true">
            {icon()}
          </div>
        )}
      </Show>
      <Show when={props.title}>{(title) => <h2 class="ura-empty-state-title">{title()}</h2>}</Show>
      <p class="ura-empty-state-desc">{props.description}</p>
      <Show when={props.action}>
        {(action) => <div class="ura-empty-state-action">{action()}</div>}
      </Show>
    </div>
  );
}
