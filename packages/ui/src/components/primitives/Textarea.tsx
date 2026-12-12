import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { createPrimitiveId, PrimitiveErrorNote, usePrimitiveTranslate } from './shared';

/**
 * Props for {@link Textarea}.
 */
export interface TextareaProps {
  readonly id?: string;
  readonly label: JSX.Element;
  /** Keep the label for assistive tech only (e.g. inside a `<PropertyRow />` that already shows it). */
  readonly hideLabel?: boolean;
  readonly value: string;
  readonly placeholder?: string;
  /** Monospace text for code, prompts and markdown (`--ura-font-code`). */
  readonly mono?: boolean;
  readonly spellcheck?: boolean;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly required?: boolean;
  /** Hard cap; shows a `used / max` counter under the field. */
  readonly maxLength?: number;
  readonly helperText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onInput: (value: string) => void;
  readonly onPaste?: (event: ClipboardEvent) => void;
}

/**
 * @primitive Textarea
 * @invariants
 * - Multi-line sibling of `Input`: same recessed `--ura-bg-canvas` field, `12px` radius
 *   (`rounded-control`), subtle border, focus ring, helper text and error alert.
 * - Auto-grows with its content (`field-sizing: content`) between a 120px floor and a 360px ceiling,
 *   then scrolls; the user can still drag it taller (`resize: vertical`).
 * - `maxLength` is enforced by the element and mirrored by a live `used / max` counter.
 * @consumers Settings › Subagents (role instructions); future provider headers and saved prompts
 */
export function Textarea(props: TextareaProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const fieldId = createPrimitiveId('textarea', props.id);
  const helperId = `${fieldId}-helper`;
  const errorId = `${fieldId}-error`;
  const counterId = `${fieldId}-count`;

  const hasHelper = (): boolean => props.helperText !== undefined && props.helperText.length > 0;
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;
  const describedBy = (): string | undefined => {
    const ids: string[] = [];
    if (hasHelper()) ids.push(helperId);
    if (props.maxLength !== undefined) ids.push(counterId);
    if (hasError()) ids.push(errorId);
    return ids.length > 0 ? ids.join(' ') : undefined;
  };

  return (
    <div class={props.hideLabel ? 'flex flex-col font-ui' : 'flex flex-col gap-2 font-ui'}>
      <div class={props.hideLabel ? 'sr-only' : 'flex items-center justify-between gap-2'}>
        <label for={fieldId} class="text-body font-label text-fg-primary">
          {props.label}
        </label>
        <Show when={props.required}>
          <span class="text-caption text-fg-muted">{t('primitive.required')}</span>
        </Show>
      </div>
      <textarea
        id={fieldId}
        value={props.value}
        placeholder={props.placeholder}
        spellcheck={
          props.spellcheck === undefined ? undefined : props.spellcheck ? 'true' : 'false'
        }
        disabled={props.disabled}
        readonly={props.readOnly}
        required={props.required}
        maxlength={props.maxLength}
        aria-required={props.required ? 'true' : undefined}
        aria-invalid={hasError() ? 'true' : undefined}
        aria-describedby={describedBy()}
        class={cn(
          'ura-textarea-field ura-autogrow scrollbar-ura w-full rounded-control bg-bg-canvas border border-solid text-fg-primary placeholder:text-fg-muted hover:border-border-strong focus-visible:border-accent-solid focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring disabled:bg-element-fill-rest disabled:text-fg-disabled disabled:cursor-not-allowed transition-colors duration-fast ease-motion',
          props.mono === true && 'font-code',
          hasError() ? 'border-safety-error-border' : 'border-border-subtle',
        )}
        onInput={(event) => props.onInput(event.currentTarget.value)}
        onPaste={(event) => props.onPaste?.(event)}
      />
      <Show when={hasHelper() || props.maxLength !== undefined}>
        <div class="flex items-start justify-between gap-2">
          <span id={helperId} class="text-caption font-ui text-fg-secondary">
            {props.helperText}
          </span>
          <Show when={props.maxLength}>
            {(max) => (
              <span id={counterId} class="text-caption font-ui text-fg-muted tabular-nums">
                {`${String(props.value.length)} / ${String(max())}`}
              </span>
            )}
          </Show>
        </div>
      </Show>
      <Show when={props.error}>
        {(message) => <PrimitiveErrorNote id={errorId} message={message()} />}
      </Show>
    </div>
  );
}
