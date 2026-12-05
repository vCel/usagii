import { createEffect, type JSX, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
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
 * - Compact `16×16px` (`5px` radius) checkbox control (`ura-check-input`) with stroke-draw checkmark (`ura-check-path`) and reactive `indeterminate` / `aria-checked="mixed"` state.
 * @consumers Settings forms, approval/onboarding confirmations, selectable lists
 */
export function Checkbox(props: CheckboxProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const inputId = createPrimitiveId('checkbox', props.id);
  const errorId = createPrimitiveId('checkbox-error');

  let inputEl: HTMLInputElement | undefined;

  const isBlocked = (): boolean => Boolean(props.disabled || props.loading);
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;

  createEffect(() => {
    if (inputEl !== undefined) {
      inputEl.indeterminate = Boolean(props.indeterminate);
    }
  });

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
        class="min-h-control-height gap-3 px-2 rounded-field inline-flex items-center font-ui text-body font-label"
        classList={{
          'text-fg-primary': !props.disabled,
          'text-fg-disabled': Boolean(props.disabled),
          'cursor-pointer': !isBlocked(),
          'cursor-not-allowed': Boolean(props.disabled),
          'cursor-progress': Boolean(props.loading && !props.disabled),
        }}
      >
        <span
          class="ura-check-box inline-grid place-items-center shrink-0"
          classList={{
            'transition-transform': !isBlocked(),
            'duration-spring': !isBlocked(),
            'ease-spring': !isBlocked(),
          }}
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
            class="ura-check-input peer col-start-1 row-start-1 m-0 appearance-none size-6 rounded-control border border-solid border-border-strong bg-bg-canvas cursor-pointer checked:bg-accent-solid checked:border-accent-solid hover:bg-element-fill-hover hover:border-fg-primary checked:hover:bg-accent-solid-hover checked:hover:border-accent-solid-hover focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring disabled:bg-bg-subtle disabled:border-fg-disabled disabled:checked:bg-element-fill-selected disabled:cursor-not-allowed aria-invalid:border-safety-error-border"
          />
          <span class="ura-check-icon col-start-1 row-start-1 pointer-events-none flex items-center justify-center text-accent-on-solid invisible peer-checked:visible peer-disabled:text-fg-muted">
            <CheckIcon />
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
