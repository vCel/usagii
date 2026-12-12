import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { X } from '../../primitives/icon';
import {
  createPrimitiveId,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
  usePrimitiveTranslate,
} from './shared';

/**
 * Props for {@link Input}.
 */
export interface InputProps {
  readonly id?: string;
  readonly label: JSX.Element;
  /** Keep the label for assistive tech only (e.g. inside a `<PropertyRow />` that already shows it). */
  readonly hideLabel?: boolean;
  readonly value: string;
  readonly placeholder?: string;
  readonly type?: 'text' | 'search' | 'url' | 'email' | 'password';
  readonly autocomplete?: 'off';
  readonly spellcheck?: boolean;
  readonly disabled?: boolean;
  /** Selectable, readable value that cannot be edited; unlike disabled it keeps normal contrast. */
  readonly readOnly?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly required?: boolean;
  readonly clearable?: boolean;
  readonly helperText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onInput: (value: string) => void;
}

/**
 * @primitive Input
 * @invariants
 * - Recessed `36px` tall field (`rounded-control`, `12px` radius) with subtle border (`--ura-border-subtle`), linked label, optional clear pill, helper text, and error-shake validation alert.
 * - `readOnly` preserves normal contrast, focus and text selection; `disabled` blocks interaction. Neither changes the stored value.
 * - Merges state classes exclusively through `cn()` with zero `classList` usage.
 * @consumers `BrowserPreviewPanel`, settings forms, custom provider & auth modals
 */
export function Input(props: InputProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const inputId = createPrimitiveId('input', props.id);
  const helperId = `${inputId}-helper`;
  const errorId = `${inputId}-error`;
  const statusId = `${inputId}-status`;
  let inputEl: HTMLInputElement | undefined;

  const hasHelper = (): boolean => props.helperText !== undefined && props.helperText.length > 0;
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;
  const showClear = (): boolean =>
    Boolean(
      props.clearable &&
        props.value.length > 0 &&
        !props.disabled &&
        !props.readOnly &&
        !props.loading,
    );

  const describedBy = (): string | undefined => {
    const ids: string[] = [];
    if (hasHelper()) {
      ids.push(helperId);
    }
    if (hasError()) {
      ids.push(errorId);
    }
    return ids.length > 0 ? ids.join(' ') : undefined;
  };

  const handleClear = (): void => {
    props.onInput('');
    inputEl?.focus();
  };

  return (
    <div class={cn('flex flex-col font-ui', !props.hideLabel && 'gap-2')}>
      <div class={props.hideLabel ? 'sr-only' : 'flex items-center justify-between gap-2'}>
        <label for={inputId} class="text-body font-label text-fg-primary">
          {props.label}
        </label>
        <Show when={props.required}>
          <span class="text-caption text-fg-muted">{t('primitive.required')}</span>
        </Show>
      </div>
      <div class="relative flex items-center">
        <input
          ref={(el) => {
            inputEl = el;
          }}
          id={inputId}
          type={props.type ?? 'text'}
          autocomplete={props.autocomplete}
          spellcheck={
            props.spellcheck === undefined ? undefined : props.spellcheck ? 'true' : 'false'
          }
          value={props.value}
          placeholder={props.placeholder}
          disabled={props.disabled}
          readonly={props.readOnly}
          required={props.required}
          aria-required={props.required ? 'true' : undefined}
          aria-busy={props.loading ? 'true' : undefined}
          aria-invalid={hasError() ? 'true' : undefined}
          aria-describedby={describedBy()}
          class={cn(
            'ura-input-field w-full min-h-control-height px-control-padding-inline py-control-padding-block rounded-control bg-bg-canvas border border-solid text-body text-fg-primary placeholder:text-fg-muted hover:border-border-strong focus-visible:outline-none focus-visible:border-border-strong disabled:bg-element-fill-rest disabled:text-fg-disabled disabled:cursor-not-allowed transition-colors duration-fast ease-motion',
            hasError() ? 'border-safety-error-border' : 'border-border-subtle',
            showClear() && 'pr-8',
          )}
          onInput={(event) => props.onInput(event.currentTarget.value)}
        />
        <Show when={showClear()}>
          <button
            type="button"
            aria-label={t('primitive.clear')}
            class="absolute right-2 w-5 h-5 inline-flex items-center justify-center rounded-pill border-0 bg-transparent hover:bg-element-fill-hover text-fg-muted hover:text-fg-primary p-0 cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring active:scale-press active:duration-press active:ease-press transition-colors duration-fast ease-motion"
            onClick={handleClear}
          >
            <X class="w-3 h-3 stroke-icon shrink-0" aria-hidden="true" />
          </button>
        </Show>
      </div>
      <Show when={hasHelper()}>
        <span id={helperId} class="text-caption font-ui text-fg-secondary">
          {props.helperText}
        </span>
      </Show>
      <Show when={props.loading}>
        <PrimitiveStatusNote id={statusId} loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error}>
        {(message) => <PrimitiveErrorNote id={errorId} message={message()} />}
      </Show>
    </div>
  );
}
