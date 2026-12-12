import type { JSX } from '@solidjs/web';
import { createEffect, createUniqueId, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { isInstantMotion, motionAnimate } from '../motion';

/** One row in a {@link RadioRowList}. */
export interface RadioRowOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  /** Why the row cannot be chosen. Presence of a reason disables the row. */
  readonly disabledReason?: string;
  readonly disabled?: boolean;
}

/** Props for {@link RadioRowList}. */
export interface RadioRowListProps {
  readonly label: string;
  readonly options: readonly RadioRowOption[];
  /** The stored choice. The list shows it and never changes it; `onChange` only asks for a change. */
  readonly value: string | null;
  readonly onChange: (id: string) => void;
  /** Disables every row, e.g. while the session is busy. Reasons stay visible. */
  readonly disabled?: boolean;
  readonly class?: string;
}

function joinIds(...ids: readonly (string | undefined)[]): string | undefined {
  const present = ids.filter((id): id is string => id !== undefined);
  return present.length > 0 ? present.join(' ') : undefined;
}

function isRowDisabled(option: RadioRowOption): boolean {
  return option.disabled === true || option.disabledReason !== undefined;
}

function arrowStep(key: string): 1 | -1 | undefined {
  if (key === 'ArrowDown' || key === 'ArrowRight') {
    return 1;
  }
  if (key === 'ArrowUp' || key === 'ArrowLeft') {
    return -1;
  }
  return undefined;
}

function nextEnabledIndex(options: readonly RadioRowOption[], from: number, step: 1 | -1): number {
  const count = options.length;
  for (let offset = 1; offset <= count; offset += 1) {
    const candidate = (((from + step * offset) % count) + count) % count;
    const option = options[candidate];
    if (option !== undefined && !isRowDisabled(option)) {
      return candidate;
    }
  }
  return -1;
}

/**
 * @primitive RadioRowList
 * @invariants
 * - Exclusive choice only: a `radiogroup` of native `input[type=radio]` elements sharing one `name`. The checked
 *   radio is `props.value`, bound reactively; the grid never changes `value` itself, so `onChange` is the only way out.
 * - Controlled DOM: a native radio checks itself on click and on arrow keys before the consumer answers. After every
 *   such change the list re-applies `props.value` to every radio (`checked` and `defaultChecked`), so a deferred,
 *   rejected or ignored change leaves the stored row checked and highlighted. No pending choice is guessed.
 * - Each row is a `label` that spans the full width, so the whole row is the hit target. The label text is the
 *   radio's accessible name (`aria-labelledby`); the description and disabled reason are its `aria-describedby`.
 * - Layout: a text column (label, then description, then reason) and a trailing native indicator in an aligned
 *   column. Rows are separated by `--ura-space-2` (8px) and use an 8px radius.
 * - Disabled rows (`disabled` or a `disabledReason`) and a disabled group (`disabled`) are native `disabled` radios:
 *   not focusable, not choosable, and shown with their reason. The group sets `aria-disabled`.
 * - Arrow keys (Up/Down/Left/Right) move focus to the next enabled row, wrapping and skipping disabled rows, and
 *   choose it, as native radio groups do. The default native arrow step is prevented so only one move happens.
 * - Focus-visible is a solid outline on the row; the chosen row gets a 1px accent inset edge. Reduced motion removes
 *   transitions; forced colours turn the chosen edge and the focus outline into `Highlight` borders and outlines.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers CustomEndpoints detail (busy-disabled) and editor (Assigned Harnesses); future single-choice settings lists
 */
function currentTranslateY(el: HTMLElement): number {
  if (typeof getComputedStyle === 'undefined' || typeof DOMMatrixReadOnly === 'undefined') return 0;
  const transform = getComputedStyle(el).transform;
  if (!transform || transform === 'none') return 0;
  return new DOMMatrixReadOnly(transform).m42;
}

export function RadioRowList(props: RadioRowListProps): JSX.Element {
  const groupName = createUniqueId();
  const inputs = new Map<string, HTMLInputElement>();
  const rows = new Map<string, HTMLLabelElement>();
  let listEl: HTMLDivElement | undefined;
  let highlightEl: HTMLSpanElement | undefined;
  let prevTop: number | null = null;

  const isGroupDisabled = (): boolean => props.disabled === true;
  const isInactive = (option: RadioRowOption): boolean =>
    isGroupDisabled() || isRowDisabled(option);
  const indexOfId = (id: string): number => props.options.findIndex((option) => option.id === id);

  const placeHighlight = (animate: boolean): void => {
    if (!listEl || !highlightEl) return;
    const activeRow = props.value !== null ? rows.get(props.value) : undefined;
    if (!activeRow || activeRow.offsetHeight <= 0) {
      highlightEl.style.visibility = 'hidden';
      prevTop = null;
      return;
    }

    const top = activeRow.offsetTop;
    const height = activeRow.offsetHeight;
    const fromTop = prevTop;
    prevTop = top;

    highlightEl.style.top = `${top}px`;
    highlightEl.style.height = `${height}px`;
    highlightEl.style.visibility = 'visible';

    if (!animate || fromTop === null || isInstantMotion()) {
      highlightEl.style.transform = '';
      return;
    }
    const dy = fromTop - top + currentTranslateY(highlightEl);
    if (Math.abs(dy) < 0.5) return;
    void motionAnimate(
      highlightEl,
      { transform: [`translateY(${dy}px)`, 'none'] },
      { spring: 'soft', interruptFromCurrent: true },
    );
  };

  let hasInitialized = false;
  createEffect(
    () => [props.value, props.options.map((o) => o.id).join('\0')] as const,
    () => {
      if (!hasInitialized) {
        hasInitialized = true;
        return;
      }
      placeHighlight(true);
    },
  );

  createEffect(
    () => undefined,
    () => {
      placeHighlight(false);
      if (typeof ResizeObserver === 'undefined' || !listEl) return;
      const resize = new ResizeObserver(() => placeHighlight(false));
      resize.observe(listEl);
      return () => resize.disconnect();
    },
  );

  // Why: the browser checks a radio on click or arrow key before the consumer has stored the change.
  // Re-applying the stored value keeps the DOM on it when the change is deferred, rejected or ignored.
  const syncChecked = (): void => {
    for (const option of props.options) {
      const input = inputs.get(option.id);
      if (input === undefined) {
        continue;
      }
      const checked = option.id === props.value;
      input.checked = checked;
      input.defaultChecked = checked;
    }
  };

  const choose = (option: RadioRowOption): void => {
    if (isInactive(option) || option.id === props.value) {
      return;
    }
    props.onChange(option.id);
  };

  const handleKeyDown = (id: string, event: KeyboardEvent): void => {
    const step = arrowStep(event.key);
    if (step === undefined) {
      return;
    }
    event.preventDefault();
    if (isGroupDisabled()) {
      return;
    }
    const target = props.options[nextEnabledIndex(props.options, indexOfId(id), step)];
    if (target === undefined) {
      return;
    }
    inputs.get(target.id)?.focus();
    choose(target);
    syncChecked();
  };

  return (
    <div
      ref={listEl}
      role="radiogroup"
      aria-label={props.label}
      aria-disabled={isGroupDisabled() ? 'true' : undefined}
      class={cn('ura-radio-row-list', props.class)}
    >
      <span
        ref={highlightEl}
        aria-hidden="true"
        data-radio-highlight="true"
        class="ura-radio-row-highlight"
      />
      <For each={props.options}>
        {(option) => {
          const labelId = `${groupName}-${option.id}-label`;
          const descriptionId = `${groupName}-${option.id}-description`;
          const reasonId = `${groupName}-${option.id}-reason`;

          return (
            <label
              ref={(el) => {
                rows.set(option.id, el);
              }}
              class="ura-radio-row"
              data-checked={props.value === option.id ? 'true' : undefined}
              data-disabled={isInactive(option) ? 'true' : undefined}
            >
              <span class="ura-radio-row-text">
                <span id={labelId} class="ura-radio-row-label">
                  {option.label}
                </span>
                <Show when={option.description}>
                  <span id={descriptionId} class="ura-radio-row-description">
                    {option.description}
                  </span>
                </Show>
                <Show when={option.disabledReason}>
                  <span id={reasonId} class="ura-radio-row-reason">
                    {option.disabledReason}
                  </span>
                </Show>
              </span>
              <input
                ref={(el) => {
                  inputs.set(option.id, el);
                }}
                type="radio"
                class="ura-radio-row-input"
                name={groupName}
                value={option.id}
                checked={props.value === option.id}
                disabled={isInactive(option)}
                aria-labelledby={labelId}
                aria-describedby={joinIds(
                  option.description !== undefined ? descriptionId : undefined,
                  option.disabledReason !== undefined ? reasonId : undefined,
                )}
                onChange={() => {
                  choose(option);
                  syncChecked();
                }}
                onKeyDown={(event) => handleKeyDown(option.id, event)}
              />
            </label>
          );
        }}
      </For>
    </div>
  );
}
