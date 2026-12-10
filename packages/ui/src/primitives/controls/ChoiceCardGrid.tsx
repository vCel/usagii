import type { JSX } from '@solidjs/web';
import { createUniqueId, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';

/** Tones a {@link ChoiceCardBadge} may take. */
export type ChoiceCardBadgeTone = 'neutral' | 'info' | 'success';

/** A status badge shown under a card's description. */
export interface ChoiceCardBadge {
  readonly label: string;
  readonly tone?: ChoiceCardBadgeTone;
}

/** One selectable card in a {@link ChoiceCardGrid}. */
export interface ChoiceCardItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly badges?: readonly ChoiceCardBadge[];
  readonly media?: () => JSX.Element;
  readonly disabled?: boolean;
}

/** Props for {@link ChoiceCardGrid}. */
export interface ChoiceCardGridProps {
  readonly ariaLabel: string;
  readonly value: string | null;
  readonly onChange: (id: string) => void;
  readonly items: readonly ChoiceCardItem[];
  readonly busyId?: string | null;
  readonly disabled?: boolean;
  readonly class?: string;
}

function stepEnabled(
  count: number,
  from: number,
  step: 1 | -1,
  isSkipped: (index: number) => boolean,
): number {
  for (let offset = 1; offset <= count; offset += 1) {
    const candidate = (((from + step * offset) % count) + count) % count;
    if (!isSkipped(candidate)) {
      return candidate;
    }
  }
  return -1;
}

function edgeEnabled(
  count: number,
  fromEnd: boolean,
  isSkipped: (index: number) => boolean,
): number {
  const order = fromEnd
    ? Array.from({ length: count }, (_, i) => count - 1 - i)
    : Array.from({ length: count }, (_, i) => i);
  return order.find((index) => !isSkipped(index)) ?? -1;
}

/**
 * @primitive ChoiceCardGrid
 * @invariants
 * - Radio group of cards on `repeat(auto-fill, minmax(var(--ura-choice-card-min), 1fr))`, each card a `12px` radius
 *   surface of fixed height (`--ura-choice-card-height`): optional media on top, then a footer row with a one-line
 *   label and description (ellipsis) on the left and small mono status chips on the right. Chips carry only
 *   neutral, info and success states; anything needing the R6 icon-plus-label warning treatment belongs elsewhere.
 * - Roving tabIndex: the checked card is the single tab stop, or the first enabled card when none is checked.
 *   ArrowRight/ArrowDown and ArrowLeft/ArrowUp move (wrapping) and select, Home/End jump to the ends, and both skip
 *   disabled cards (WAI-ARIA radio group). Space and Enter select; click selects.
 * - Controlled: the grid never changes `value` itself. `onChange` is not called for the already-checked card, for a
 *   disabled card, or for the `busyId` card, which shows `aria-busy` and a spinner while its change is in flight.
 * - Checked state is a solid `box-shadow` ring that becomes a solid `outline` under forced colours; focus-visible is a
 *   solid outline. Reduced motion removes transitions and the spinner animation.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers Appearance theme picker, future model and layout choosers
 */
export function ChoiceCardGrid(props: ChoiceCardGridProps): JSX.Element {
  const groupId = createUniqueId();
  const cardRefs: Array<HTMLDivElement | undefined> = [];

  const isSkipped = (index: number): boolean =>
    Boolean(props.disabled || props.items[index]?.disabled);

  const isBusy = (index: number): boolean =>
    props.busyId !== undefined && props.busyId !== null && props.items[index]?.id === props.busyId;

  const tabStopIndex = (): number => {
    const checked = props.items.findIndex((item) => item.id === props.value);
    if (checked >= 0 && !isSkipped(checked)) {
      return checked;
    }
    return edgeEnabled(props.items.length, false, isSkipped);
  };

  const activate = (index: number): void => {
    if (isSkipped(index) || isBusy(index)) {
      return;
    }
    const item = props.items[index];
    if (item === undefined || item.id === props.value) {
      return;
    }
    props.onChange(item.id);
  };

  const moveTo = (index: number): void => {
    if (index < 0) {
      return;
    }
    cardRefs[index]?.focus();
    activate(index);
  };

  const handleKeyDown = (index: number, event: KeyboardEvent): void => {
    if (props.disabled) {
      return;
    }
    const count = props.items.length;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault();
        moveTo(stepEnabled(count, index, 1, isSkipped));
        return;
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault();
        moveTo(stepEnabled(count, index, -1, isSkipped));
        return;
      case 'Home':
        event.preventDefault();
        moveTo(edgeEnabled(count, false, isSkipped));
        return;
      case 'End':
        event.preventDefault();
        moveTo(edgeEnabled(count, true, isSkipped));
        return;
      case ' ':
      case 'Enter':
        event.preventDefault();
        activate(index);
        return;
      default:
        return;
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label={props.ariaLabel}
      aria-disabled={props.disabled ? 'true' : undefined}
      class={cn('ura-choice-grid', props.class)}
    >
      {/* Index, not For: callers rebuild item objects on every change, and keying by position keeps each card's
          DOM node (and focus) stable across those rebuilds. */}
      <For keyed={false} each={props.items}>
        {(itemAt, i) => {
          const index = (): number => i;
          const item = {
            get id() {
              return itemAt().id;
            },
            get label() {
              return itemAt().label;
            },
            get description() {
              return itemAt().description;
            },
            get badges() {
              return itemAt().badges;
            },
            get media() {
              return itemAt().media;
            },
          };
          const checked = (): boolean => item.id === props.value;
          const skipped = (): boolean => isSkipped(index());
          const busy = (): boolean => isBusy(index());
          const descriptionId = (): string => `${groupId}-${index()}-description`;

          return (
            // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radio-group card pattern; a card holds media, description and badges, which a native radio input cannot label as one target
            // biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex
            <div
              ref={(el) => {
                cardRefs[index()] = el;
              }}
              role="radio"
              class="ura-choice-card"
              tabindex={tabStopIndex() === index() ? 0 : -1}
              aria-checked={checked() ? 'true' : 'false'}
              aria-disabled={skipped() ? 'true' : undefined}
              aria-busy={busy() ? 'true' : undefined}
              aria-describedby={item.description ? descriptionId() : undefined}
              data-checked={checked() ? 'true' : undefined}
              data-disabled={skipped() ? 'true' : undefined}
              data-busy={busy() ? 'true' : undefined}
              onClick={() => {
                cardRefs[index()]?.focus();
                activate(index());
              }}
              onKeyDown={(event) => handleKeyDown(index(), event)}
            >
              <Show when={item.media}>
                <div class="ura-choice-card-media">{item.media?.()}</div>
              </Show>
              <div class="ura-choice-card-footer">
                <div class="ura-choice-card-text">
                  <span class="ura-choice-card-label">{item.label}</span>
                  <Show when={item.description}>
                    <span id={descriptionId()} class="ura-choice-card-description">
                      {item.description}
                    </span>
                  </Show>
                </div>
                <Show when={item.badges !== undefined && item.badges.length > 0}>
                  <div class="ura-choice-card-badges">
                    <For each={item.badges}>
                      {(badge) => (
                        <span class="ura-choice-card-chip" data-tone={badge.tone ?? 'neutral'}>
                          {badge.label}
                        </span>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
              <Show when={busy()}>
                <span class="ura-choice-card-spinner" aria-hidden="true" />
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}
