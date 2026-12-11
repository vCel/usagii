import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { Plus } from '../icon';
import type { ChoiceCardBadge } from './ChoiceCardGrid';

/** One openable card in an {@link ActionCardGrid}. */
export interface ActionCardItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  /** Small mono status chips at the card's top-right (same chip grammar as `ChoiceCardGrid`). */
  readonly chips?: readonly ChoiceCardBadge[];
  /** Small visual before the label (e.g. a letter mark); decorative, the label names the card. */
  readonly leading?: () => JSX.Element;
  /**
   * Control at the card's top-right, rendered beside the open target and never inside it. Its presence
   * selects the split layout, so the card surface wraps the open target and the control.
   */
  readonly trailing?: () => JSX.Element;
  /**
   * Metadata row below a thin divider, outside the open target. Its presence selects the split layout;
   * interactive controls belong in `trailing`.
   */
  readonly footer?: () => JSX.Element;
  readonly disabled?: boolean;
  /** Highlights the card border in safety-error tones when the item needs user attention. */
  readonly error?: boolean;
  /** Optional native tooltip describing the card's status or error. */
  readonly title?: string;
}

/** Optional dashed-outline action card rendered as the first slot in an {@link ActionCardGrid}. */
export interface ActionCardLeadingAction {
  readonly label: string;
  readonly description?: string;
  readonly ariaLabel?: string;
  readonly onClick: () => void;
}

/** Props for {@link ActionCardGrid}. */
export interface ActionCardGridProps {
  readonly ariaLabel: string;
  readonly items: readonly ActionCardItem[];
  readonly onOpen: (id: string) => void;
  /** Optional dashed-outline "+" card rendered as the first slot in the grid. */
  readonly leadingAction?: ActionCardLeadingAction;
  /** Shown in place of the grid when `items` is empty and no `leadingAction` is supplied. */
  readonly empty?: JSX.Element;
  /** `tall` gives each card the taller height that fits a footer; `default` keeps the one-row height. */
  readonly density?: 'default' | 'tall';
  readonly class?: string;
}

function isSplit(item: ActionCardItem): boolean {
  return item.trailing !== undefined || item.footer !== undefined;
}

/**
 * @primitive ActionCardGrid
 * @invariants
 * - A labelled list of button cards on the same grid and card grammar as `<ChoiceCardGrid />`
 *   (`repeat(auto-fill, minmax(min(100%, var(--ura-choice-card-min)), 1fr))`, `12px` cards; one row: optional leading mark,
 *   label and description, then mono status chips pushed to the top-right and wrapping inside half the card),
 *   but each card *opens* something (`onOpen(id)`) instead of being a selected value: no checked state, native
 *   `<button>` semantics, so Tab moves card to card and Enter/Space open.
 * - Two columns when two `--ura-choice-card-min` cards and the gap fit; one column below that width, and never
 *   wider than its container. `data-narrow-columns="1"` marks the single-column count for that width.
 * - Fixed card height: `--ura-action-card-height` by default, `--ura-action-card-tall-height` for `density="tall"`.
 *   Label and description are one line each with an ellipsis.
 * - A card with neither `trailing` nor `footer` is one native button. A card with either is a split surface: the
 *   open target is a button wrapping only the card body, and `trailing` and `footer` are siblings of it inside the
 *   surface, never descendants of it.
 * - No interactive control is nested in the open target; a `trailing` control is the only place for a button, switch or menu.
 * - Disabled cards stay in the list (`disabled`, never `onOpen`).
 * - Optional `leadingAction` renders a dashed-outline "+" card as the first grid slot sharing the same card height and radius.
 * - `error` marks a card surface with `data-error="true"` (safety-error outline) while keeping the card openable so users can
 *   inspect and fix the issue. `title` is the surface's tooltip. Both land on the split surface for a split card and on the
 *   single button otherwise, so a plain card shows the same error and tooltip as a split one.
 * - Takes plain items only; zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers Settings Providers grid and Add provider catalog (`ProvidersPanel`); planned Extensions and Subagent preset grids. The
 *   Harnesses roster is not a consumer: its rows expand in place.
 */
export function ActionCardGrid(props: ActionCardGridProps): JSX.Element {
  const classes = () =>
    cn(
      'ura-choice-grid ura-action-grid',
      props.density === 'tall' && 'ura-action-grid-tall',
      props.class,
    );

  const openTarget = (item: ActionCardItem, split: boolean) => (
    <button
      type="button"
      class={split ? 'ura-action-card ura-action-card-open' : 'ura-choice-card ura-action-card'}
      disabled={item.disabled}
      data-error={!split && item.error ? 'true' : undefined}
      title={split ? undefined : item.title}
      onClick={() => props.onOpen(item.id)}
    >
      <span class="ura-action-card-head">
        <Show when={item.leading}>
          {(leading) => (
            <span class="ura-action-card-leading" aria-hidden="true">
              {leading()()}
            </span>
          )}
        </Show>
        <span class="ura-choice-card-text">
          <span class="ura-action-card-title-row">
            <span class="ura-choice-card-label">{item.label}</span>
            <Show when={item.chips !== undefined && item.chips.length > 0}>
              <span class="ura-choice-card-badges ura-action-card-chips">
                <For each={item.chips}>
                  {(chip) => (
                    <span class="ura-choice-card-chip" data-tone={chip.tone ?? 'neutral'}>
                      {chip.label}
                    </span>
                  )}
                </For>
              </span>
            </Show>
          </span>
          <Show when={item.description}>
            <span class="ura-choice-card-description">{item.description}</span>
          </Show>
        </span>
      </span>
    </button>
  );

  return (
    <Show when={props.items.length > 0 || props.leadingAction !== undefined} fallback={props.empty}>
      <ul aria-label={props.ariaLabel} class={classes()} data-narrow-columns="1">
        <Show when={props.leadingAction}>
          {(action) => (
            <li class="ura-action-grid-item">
              <button
                type="button"
                class="ura-action-card-add"
                aria-label={action().ariaLabel ?? action().label}
                onClick={() => action().onClick()}
              >
                <span class="ura-action-card-add-icon" aria-hidden="true">
                  <Plus class="stroke-icon w-4 h-4" aria-hidden="true" />
                </span>
                <span class="ura-action-card-add-label">{action().label}</span>
                <Show when={action().description}>
                  {(desc) => <span class="ura-action-card-add-desc">{desc()}</span>}
                </Show>
              </button>
            </li>
          )}
        </Show>
        <For each={props.items}>
          {(item) => (
            <li class="ura-action-grid-item">
              <Show when={isSplit(item)} fallback={openTarget(item, false)}>
                <div
                  class="ura-action-card-split"
                  data-disabled={item.disabled ? 'true' : undefined}
                  data-error={item.error ? 'true' : undefined}
                  title={item.title}
                >
                  {openTarget(item, true)}
                  <Show when={item.trailing}>
                    {(trailing) => <span class="ura-action-card-trailing">{trailing()()}</span>}
                  </Show>
                  <Show when={item.footer}>
                    {(footer) => <span class="ura-action-card-footer">{footer()()}</span>}
                  </Show>
                </div>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
