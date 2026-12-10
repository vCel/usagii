import type { JSX } from '@solidjs/web';
import { createUniqueId, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { Plus } from '../icon';

/**
 * @primitive DashedAddButton
 * @invariants
 * - Domain-free dashed action container placed at the bottom of editable lists or inside empty list cards.
 * - Renders two states behind one surface: a spacious centered empty-state card (`empty={true}`) and a compact `36px` full-width footer button (`empty={false}`).
 * - Automatically renders nothing when `hidden` is true (for example when a list reaches max capacity or an inline composer is already open).
 * - Uses `1px dashed var(--ura-border-strong)` and `var(--ura-radius-field)` (`12px`), with constant font weight across rest/hover/active states and `scale(0.985)` press feedback.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `SubagentsSettingsPanel` (Fallback models, Tools, Hooks), future editable list editors (MCP servers, allowlists, hooks).
 */
export interface DashedAddButtonProps {
  /** Primary button label (shown in compact footer mode, and as empty-state title fallback). */
  readonly label: string;
  /** True when the list has zero items: renders the spacious centered empty-state button. */
  readonly empty?: boolean;
  /** Optional headline shown in empty state (defaults to `label`). */
  readonly emptyTitle?: string;
  /** Optional muted helper description shown below `emptyTitle` in empty state. */
  readonly emptyDescription?: string;
  /** Optional custom icon for the empty-state tile (defaults to `<Plus />`). */
  readonly emptyIcon?: JSX.Element;
  /** Optional leading icon for compact footer mode (defaults to `<Plus />`). */
  readonly icon?: JSX.Element;
  /** Omit outer card footer padding & hairline divider when mounted inside a stacked field. */
  readonly bare?: boolean;
  /** Hide the button completely (e.g. when the list is at max capacity). */
  readonly hidden?: boolean;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly ref?: (el: HTMLButtonElement) => void;
  readonly onClick: (event: MouseEvent) => void;
  readonly class?: string;
}

export function DashedAddButton(props: DashedAddButtonProps): JSX.Element {
  const isEmpty = (): boolean => props.empty === true;
  const descId = createUniqueId();

  const renderButton = (): JSX.Element => (
    <button
      ref={props.ref}
      type="button"
      class={cn('ura-dashed-add', props.class)}
      data-dashed-add="true"
      data-empty={isEmpty() ? 'true' : 'false'}
      disabled={props.disabled}
      aria-label={props.ariaLabel ?? (isEmpty() ? props.label : undefined)}
      aria-describedby={isEmpty() && props.emptyDescription ? descId : undefined}
      onClick={(event) => props.onClick(event)}
    >
      <Show
        when={isEmpty()}
        fallback={
          <>
            {props.icon ?? <Plus class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
            <span>{props.label}</span>
          </>
        }
      >
        <span class="ura-dashed-add-icon" aria-hidden="true">
          {props.emptyIcon ?? <Plus class="stroke-icon w-4 h-4" aria-hidden="true" />}
        </span>
        <span class="ura-dashed-add-title">{props.emptyTitle ?? props.label}</span>
        <Show when={props.emptyDescription}>
          {(desc) => (
            <span id={descId} class="ura-dashed-add-desc">
              {desc()}
            </span>
          )}
        </Show>
      </Show>
    </button>
  );

  return (
    <Show when={!props.hidden}>
      <Show when={!props.bare} fallback={renderButton()}>
        <div class="ura-dashed-add-wrap" data-empty={isEmpty() ? 'true' : 'false'}>
          {renderButton()}
        </div>
      </Show>
    </Show>
  );
}
