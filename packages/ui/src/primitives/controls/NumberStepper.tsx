import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import {
  createPrimitiveId,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
} from '../../components/primitives/shared';
import type { SupportedLocale } from '../../i18n/types';
import { Minus, Plus, RotateCcw } from '../icon';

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
 * - Pill-shaped `- [value] +` stepper (`rounded-pill`, `36px` height, `tabular-nums` readout) with optional
 *   trailing `unit` label and circular reset button when `defaultValue` is supplied.
 * - Clamps updates to `[min, max]` and suppresses changes while `disabled` or `loading`.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports; zero raw CSS literals.
 * @consumers `AppearancePanel` (`Interface/Chat/Terminal/Editor font size`, `Spacing density`), future Terminal & Agent settings
 */
export function NumberStepper(props: NumberStepperProps): JSX.Element {
  const errorId = createPrimitiveId('stepper-error');
  const step = (): number => Math.max(1, props.step ?? 1);
  const isBlocked = (): boolean => Boolean(props.disabled || props.loading);
  const canDecrement = (): boolean => !isBlocked() && props.value > props.min;
  const canIncrement = (): boolean => !isBlocked() && props.value < props.max;
  const isDefault = (): boolean =>
    props.defaultValue !== undefined && props.value === props.defaultValue;
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;

  const commit = (next: number): void => {
    if (isBlocked()) return;
    const clamped = Math.min(props.max, Math.max(props.min, Math.round(next)));
    if (clamped !== props.value) {
      props.onChange(clamped);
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
            disabled={!canDecrement()}
            onClick={() => commit(props.value - step())}
          >
            <Minus class="ura-stepper-icon stroke-icon" aria-hidden="true" />
          </button>
          <span class="ura-stepper-value font-code" aria-live="polite">
            {props.value}
          </span>
          <button
            type="button"
            class="ura-stepper-btn"
            aria-label={props.incrementLabel ?? `Increase ${props.ariaLabel}`}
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
