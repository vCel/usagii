import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show } from 'solid-js';
import {
  createPrimitiveId,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
} from '../../components/primitives/shared';
import type { SupportedLocale } from '../../i18n/types';
import { Minus, Plus, RotateCcw } from '../icon';
import { isInstantMotion, motionAnimate } from '../motion';

/** Props for {@link NumberStepper}. */
export interface NumberStepperProps {
  readonly id?: string;
  readonly ariaLabel: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly unit?: string;
  readonly defaultValue?: number;
  readonly resetLabel?: string;
  readonly decrementLabel?: string;
  readonly incrementLabel?: string;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (value: number) => void;
}

/**
 * @primitive NumberStepper
 * @invariants
 * - Pill-shaped `- [input] +` stepper (`rounded-pill`, `36px` height, `tabular-nums` editable numeric
 *   input) with directional `snappy`-spring roll animation on increment/decrement, optional trailing
 *   `unit` label, and circular reset button when `defaultValue` is supplied.
 * - Clamps updates to `[min, max]` and suppresses changes while `disabled` or `loading`.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports; zero raw CSS literals.
 * @consumers `AppearancePanel` (`Interface/Chat/Terminal/Editor font size`, `Spacing density`), future Terminal & Agent settings
 */
export function NumberStepper(props: NumberStepperProps): JSX.Element {
  const errorId = createPrimitiveId('stepper-error');
  const [draft, setDraft] = createSignal(String(props.value));
  const [editing, setEditing] = createSignal(false);
  let inputEl: HTMLInputElement | undefined;
  let prevValue = props.value;

  const step = (): number => Math.max(1, props.step ?? 1);
  const isBlocked = (): boolean => Boolean(props.disabled || props.loading);
  const canDecrement = (): boolean => !isBlocked() && props.value > props.min;
  const canIncrement = (): boolean => !isBlocked() && props.value < props.max;
  const isDefault = (): boolean =>
    props.defaultValue !== undefined && props.value === props.defaultValue;
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;

  createEffect(
    () => props.value,
    (next) => {
      if (!editing()) {
        setDraft(String(next));
      }
      const delta = next - prevValue;
      prevValue = next;
      if (delta === 0 || !inputEl || isInstantMotion()) return;
      const startY = delta > 0 ? 8 : -8;
      void motionAnimate(
        inputEl,
        {
          opacity: [0.35, 1],
          transform: [`translateY(${startY}px)`, 'translateY(0px)'],
        },
        { spring: 'snappy', interruptFromCurrent: true },
      );
    },
  );

  const commit = (next: number): void => {
    if (isBlocked()) return;
    const clamped = Math.min(props.max, Math.max(props.min, Math.round(next)));
    setDraft(String(clamped));
    if (clamped !== props.value) {
      props.onChange(clamped);
    }
  };

  const commitDraft = (): void => {
    const trimmed = draft().trim();
    if (trimmed === '' || trimmed === '-') {
      setDraft(String(props.value));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setDraft(String(props.value));
      return;
    }
    commit(parsed);
  };

  const handleInputKeyDown = (event: KeyboardEvent): void => {
    if (isBlocked()) return;
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      commit(props.value + step());
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      commit(props.value - step());
    } else if (event.key === 'Enter') {
      event.preventDefault();
      commitDraft();
      inputEl?.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setDraft(String(props.value));
      inputEl?.blur();
    }
  };

  return (
    <div class="flex flex-col gap-2 font-ui">
      <fieldset
        id={props.id}
        aria-label={props.ariaLabel}
        aria-busy={props.loading ? 'true' : undefined}
        aria-invalid={hasError() ? 'true' : undefined}
        aria-describedby={hasError() ? errorId : undefined}
        class="ura-stepper-wrap"
      >
        <div class="ura-stepper-track" data-error={hasError() ? 'true' : undefined}>
          <button
            type="button"
            class="ura-stepper-btn"
            aria-label={props.decrementLabel ?? `Decrease ${props.ariaLabel}`}
            data-ripple={canDecrement() ? 'true' : undefined}
            disabled={!canDecrement()}
            onClick={() => commit(props.value - step())}
          >
            <Minus class="ura-stepper-icon stroke-icon" aria-hidden="true" />
          </button>
          <span class="ura-stepper-value-wrap">
            <input
              ref={(el) => {
                inputEl = el;
              }}
              type="text"
              inputmode="numeric"
              aria-label={props.ariaLabel}
              class="ura-stepper-value font-code"
              value={draft()}
              disabled={isBlocked()}
              onFocus={(event) => {
                setEditing(true);
                event.currentTarget.select();
              }}
              onInput={(event) => {
                const cleaned = event.currentTarget.value.replace(/[^0-9-]/g, '');
                setDraft(cleaned);
                if (cleaned !== event.currentTarget.value) {
                  event.currentTarget.value = cleaned;
                }
              }}
              onBlur={() => {
                setEditing(false);
                commitDraft();
              }}
              onKeyDown={handleInputKeyDown}
            />
          </span>
          <button
            type="button"
            class="ura-stepper-btn"
            aria-label={props.incrementLabel ?? `Increase ${props.ariaLabel}`}
            data-ripple={canIncrement() ? 'true' : undefined}
            disabled={!canIncrement()}
            onClick={() => commit(props.value + step())}
          >
            <Plus class="ura-stepper-icon stroke-icon" aria-hidden="true" />
          </button>
        </div>
        <Show when={props.unit}>{(unit) => <span class="ura-stepper-unit">{unit()}</span>}</Show>
        <Show when={props.defaultValue !== undefined}>
          <button
            type="button"
            class="ura-prop-reset-btn"
            aria-label={props.resetLabel ?? `Reset ${props.ariaLabel}`}
            data-tooltip={props.resetLabel ?? `Reset ${props.ariaLabel}`}
            disabled={isBlocked() || isDefault()}
            onClick={() => {
              if (props.defaultValue !== undefined) {
                commit(props.defaultValue);
              }
            }}
          >
            <RotateCcw class="ura-prop-reset-icon stroke-icon" aria-hidden="true" />
          </button>
        </Show>
      </fieldset>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={hasError()}>
        <PrimitiveErrorNote id={errorId} message={props.error ?? ''} />
      </Show>
    </div>
  );
}
