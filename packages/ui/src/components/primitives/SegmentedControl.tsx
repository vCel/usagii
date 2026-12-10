import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { PrimitiveErrorNote, PrimitiveStatusNote } from './shared';

/**
 * Single option passed to {@link SegmentedControl}.
 */
export interface SegmentOption<T extends string = string> {
  readonly value: T;
  readonly label: JSX.Element;
  readonly disabled?: boolean;
}

/** Visual tone of {@link SegmentedControl}. */
export type SegmentedControlVariant = 'neutral' | 'accent';

/**
 * Props for {@link SegmentedControl}.
 */
export interface SegmentedControlProps<T extends string = string> {
  readonly ariaLabel: string;
  readonly options: readonly SegmentOption<T>[];
  readonly value: T;
  readonly variant?: SegmentedControlVariant;
  readonly compact?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (value: T) => void;
}

const TRACK_CLASS =
  'ura-segmented-track relative inline-grid m-0 w-fit max-w-full min-w-0 rounded-pill bg-element-fill-rest border border-solid border-border-subtle p-1';

const SEGMENT_CLASS =
  'ura-segmented-btn relative z-10 inline-flex items-center justify-center rounded-pill border-0 bg-transparent hover:text-fg-primary aria-pressed:text-fg-primary px-control-padding-inline font-ui font-label text-body text-fg-secondary cursor-pointer transition-colors duration-fast ease-motion motion-reduce:transition-none disabled:cursor-not-allowed disabled:text-fg-disabled focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

function findNextEnabledWrap(
  count: number,
  fromIndex: number,
  step: 1 | -1,
  isDisabled: (index: number) => boolean,
): number {
  for (let offset = 1; offset <= count; offset += 1) {
    const candidate = (fromIndex + step * offset + count) % count;
    if (!isDisabled(candidate)) {
      return candidate;
    }
  }
  return -1;
}

function findEdgeEnabled(
  count: number,
  fromEnd: boolean,
  isDisabled: (index: number) => boolean,
): number {
  if (fromEnd) {
    for (let i = count - 1; i >= 0; i -= 1) {
      if (!isDisabled(i)) {
        return i;
      }
    }
  } else {
    for (let i = 0; i < count; i += 1) {
      if (!isDisabled(i)) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * @primitive SegmentedControl
 * @invariants
 * - Equal-width grid pill track (`rounded-pill`) with a smooth spring-gliding active pill indicator (`260ms --ura-ease-spring-soft`), zero harsh border outlines around selected items.
 * - Preserves roving tabIndex and ArrowRight/ArrowLeft/Home/End keyboard navigation, with compact sizing for dense toolbars.
 * @consumers `AppearancePanel`, `DeviceEmulationBar`
 */
export function SegmentedControl<T extends string = string>(
  props: SegmentedControlProps<T>,
): JSX.Element {
  const buttonRefs: Array<HTMLButtonElement | undefined> = [];
  const selectedIndex = (): number => props.options.findIndex((o) => o.value === props.value);

  const isIndexDisabled = (index: number): boolean =>
    Boolean(props.disabled || props.options[index]?.disabled);

  const activateIndex = (index: number): void => {
    if (index < 0 || isIndexDisabled(index)) {
      return;
    }
    const next = props.options[index];
    if (next === undefined) {
      return;
    }
    props.onChange(next.value);
    buttonRefs[index]?.focus();
  };

  const handleKeyDown = (index: number, event: KeyboardEvent): void => {
    if (props.disabled) {
      return;
    }
    const count = props.options.length;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      activateIndex(findNextEnabledWrap(count, index, 1, isIndexDisabled));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      activateIndex(findNextEnabledWrap(count, index, -1, isIndexDisabled));
    } else if (event.key === 'Home') {
      event.preventDefault();
      activateIndex(findEdgeEnabled(count, false, isIndexDisabled));
    } else if (event.key === 'End') {
      event.preventDefault();
      activateIndex(findEdgeEnabled(count, true, isIndexDisabled));
    }
  };

  return (
    <div class="flex flex-col gap-2 font-ui">
      <fieldset
        aria-label={props.ariaLabel}
        aria-busy={props.loading ? 'true' : undefined}
        aria-disabled={props.disabled ? 'true' : undefined}
        data-variant={props.variant ?? 'neutral'}
        style={{
          '--ura-seg-count': String(Math.max(1, props.options.length)),
          '--ura-seg-index': String(Math.max(0, selectedIndex())),
        }}
        class={cn(
          TRACK_CLASS,
          Boolean(props.error) && 'border-safety-error-border',
          Boolean(props.compact) && 'ura-segmented-compact',
        )}
      >
        <Show when={selectedIndex() >= 0}>
          <span
            aria-hidden="true"
            class="ura-segmented-indicator rounded-pill bg-element-fill-selected pointer-events-none"
          />
        </Show>
        <For each={props.options}>
          {(option, index) => {
            const isSelected = () => option.value === props.value;
            const isDisabled = () => isIndexDisabled(index());

            return (
              <button
                ref={(el) => {
                  buttonRefs[index()] = el;
                }}
                type="button"
                aria-pressed={isSelected() ? 'true' : 'false'}
                disabled={isDisabled()}
                aria-disabled={isDisabled() ? 'true' : undefined}
                tabindex={isSelected() && !isDisabled() ? 0 : -1}
                class={SEGMENT_CLASS}
                onClick={() => {
                  if (!isDisabled()) {
                    props.onChange(option.value);
                  }
                }}
                onKeyDown={(event) => handleKeyDown(index(), event)}
              >
                {option.label}
              </button>
            );
          }}
        </For>
      </fieldset>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error !== undefined && props.error.length > 0}>
        <PrimitiveErrorNote message={props.error ?? ''} />
      </Show>
    </div>
  );
}
