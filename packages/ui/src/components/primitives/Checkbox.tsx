import type { JSX } from '@solidjs/web';
import { createEffect, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { isInstantMotion, motionAnimate } from '../../primitives/motion';
import {
  CheckIcon,
  createPrimitiveId,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
  usePrimitiveTranslate,
} from './shared';

/**
 * Props for {@link Checkbox}.
 */
export interface CheckboxProps {
  readonly id?: string;
  readonly label?: JSX.Element;
  readonly ariaLabel?: string;
  readonly checked: boolean;
  readonly indeterminate?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly required?: boolean;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (checked: boolean) => void;
}

/**
 * @primitive Checkbox
 * @invariants
 * - `18×18px` (`6px` squircle) checkbox control (`ura-check-input`) with tactile press squish,
 *   `snappy` spring pop via `motionAnimate`, stroke-draw checkmark (`ura-check-path`), and animated
 *   indeterminate dash (`aria-checked="mixed"`).
 * @consumers Settings forms, approval/onboarding confirmations, selectable lists
 */
export function Checkbox(props: CheckboxProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const inputId = createPrimitiveId('checkbox', props.id);
  const errorId = createPrimitiveId('checkbox-error');

  let inputEl: HTMLInputElement | undefined;
  let boxEl: HTMLSpanElement | undefined;

  const isBlocked = (): boolean => Boolean(props.disabled || props.loading);
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;
  const isFilled = (): boolean => Boolean(props.checked || props.indeterminate);

  createEffect(
    () => Boolean(props.indeterminate),
    (indeterminate) => {
      if (inputEl !== undefined) {
        inputEl.indeterminate = indeterminate;
      }
    },
  );

  let hasMounted = false;
  createEffect(
    () => [props.checked, Boolean(props.indeterminate)] as const,
    ([checked, indeterminate]) => {
      if (!hasMounted) {
        hasMounted = true;
        return;
      }
      if (!boxEl || isInstantMotion()) return;
      const active = checked || indeterminate;
      void motionAnimate(
        boxEl,
        {
          transform: active
            ? ['translateZ(0) scale(0.88)', 'translateZ(0) scale(1.06)', 'translateZ(0) scale(1)']
            : ['translateZ(0) scale(0.92)', 'translateZ(0) scale(1)'],
        },
        { spring: 'snappy', interruptFromCurrent: true },
      );
    },
  );

  const handleClick: JSX.EventHandler<HTMLInputElement, MouseEvent> = (event) => {
    if (isBlocked()) {
      event.preventDefault();
    }
  };

  const handleKeyDown: JSX.EventHandler<HTMLInputElement, KeyboardEvent> = (event) => {
    if (isBlocked() && event.key === ' ') {
      event.preventDefault();
    }
  };

  const handleChange: JSX.EventHandler<HTMLInputElement, Event> = (event) => {
    if (isBlocked()) {
      event.currentTarget.checked = props.checked;
      return;
    }
    props.onChange(event.currentTarget.checked);
  };

  return (
    <div class="flex flex-col items-start gap-2">
      <label
        for={inputId}
        data-checked={props.checked ? 'true' : undefined}
        data-indeterminate={props.indeterminate ? 'true' : undefined}
        class={cn(
          'ura-check-label min-h-control-height gap-3 px-2 rounded-control inline-flex items-center font-ui text-body font-label select-none',
          props.disabled ? 'text-fg-disabled cursor-not-allowed' : 'text-fg-primary',
          !isBlocked() && 'cursor-pointer',
          Boolean(props.loading && !props.disabled) && 'cursor-progress',
        )}
      >
        <span
          ref={(el) => {
            boxEl = el;
          }}
          data-filled={isFilled() ? 'true' : undefined}
          data-ripple={!isBlocked() ? 'true' : undefined}
          class="ura-check-box inline-grid place-items-center shrink-0"
        >
          <input
            ref={(el) => {
              inputEl = el;
            }}
            id={inputId}
            type="checkbox"
            checked={props.checked}
            disabled={Boolean(props.disabled)}
            required={Boolean(props.required)}
            aria-label={props.ariaLabel}
            aria-checked={props.indeterminate ? 'mixed' : undefined}
            aria-busy={props.loading ? 'true' : undefined}
            aria-required={props.required ? 'true' : undefined}
            aria-invalid={hasError() ? 'true' : undefined}
            aria-describedby={hasError() ? errorId : undefined}
            onClick={handleClick}
            onKeyDown={handleKeyDown}
            onChange={handleChange}
            class="ura-check-input peer col-start-1 row-start-1 m-0 appearance-none cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring disabled:cursor-not-allowed"
          />
          <span
            aria-hidden="true"
            class={cn(
              'ura-check-icon col-start-1 row-start-1 pointer-events-none flex items-center justify-center text-accent-on-solid',
              props.disabled && 'text-fg-muted',
            )}
          >
            <Show
              when={props.indeterminate}
              fallback={<CheckIcon />}
            >
              <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  class="ura-check-dash"
                  d="M5.5 10H14.5"
                  stroke="currentColor"
                  stroke-width="2.2"
                  stroke-linecap="round"
                />
              </svg>
            </Show>
          </span>
        </span>
        <Show when={props.label !== undefined}>
          <span>{props.label}</span>
        </Show>
        <Show when={props.required}>
          <span class="text-caption font-ui text-fg-secondary">{t('primitive.required')}</span>
        </Show>
      </label>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={hasError()}>
        <PrimitiveErrorNote id={errorId} message={props.error ?? ''} />
      </Show>
    </div>
  );
}
