import type { JSX } from '@solidjs/web';
import { createRenderEffect, onCleanup, Show, untrack } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { currentTranslate, motionAnimate, stopMotion } from '../../primitives/motion/animate';
import { createPrimitiveId, PrimitiveErrorNote, PrimitiveStatusNote } from './shared';

/**
 * Props for {@link Switch}.
 */
export interface SwitchProps {
  readonly id?: string;
  readonly label?: JSX.Element;
  readonly ariaLabel?: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (checked: boolean) => void;
}

/**
 * @primitive Switch
 * @invariants
 * - Borderless `36×20px` pill toggle (`role="switch"`) with `16×16px` spring-animated thumb that squashes cleanly on press (`ura-switch-track`).
 * - Syncs `aria-checked`, Space/Enter keyboard toggling without double-firing, and loading/error notes.
 * - Merges state classes exclusively through `cn()` with zero `classList` usage.
 * @consumers `AppearancePanel`, settings forms
 */
export function Switch(props: SwitchProps): JSX.Element {
  const buttonId = createPrimitiveId('switch', props.id);
  const labelId = createPrimitiveId('switch-label');
  const errorId = createPrimitiveId('switch-error');
  const initialChecked = untrack(() => (props.checked ? 'true' : 'false'));
  let button!: HTMLButtonElement;
  let thumb!: HTMLSpanElement;

  const isBlocked = (): boolean => Boolean(props.disabled || props.loading);
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;

  const handleClick: JSX.EventHandler<HTMLButtonElement, MouseEvent> = (event) => {
    if (isBlocked()) {
      event.preventDefault();
      return;
    }
    props.onChange(!props.checked);
  };

  const handleKeyDown: JSX.EventHandler<HTMLButtonElement, KeyboardEvent> = (event) => {
    if (event.key !== ' ' && event.key !== 'Enter') {
      return;
    }
    // Prevent native button key activation so Space/Enter toggles once cleanly.
    event.preventDefault();
    if (isBlocked()) {
      return;
    }
    props.onChange(!props.checked);
  };

  const view = (
    <div class="flex flex-col gap-2">
      <div class="min-h-control-height flex items-center justify-between gap-3">
        <Show when={props.label !== undefined}>
          <span
            id={labelId}
            class={cn(
              'font-ui text-body font-label',
              props.disabled ? 'text-fg-disabled' : 'text-fg-primary',
            )}
          >
            {props.label}
          </span>
        </Show>
        <button
          ref={button}
          id={buttonId}
          type="button"
          role="switch"
          disabled={Boolean(props.disabled)}
          aria-checked={initialChecked}
          aria-disabled={props.disabled ? 'true' : undefined}
          aria-busy={props.loading ? 'true' : undefined}
          aria-invalid={hasError() ? 'true' : undefined}
          aria-label={props.ariaLabel}
          aria-labelledby={props.label !== undefined ? labelId : undefined}
          aria-describedby={hasError() ? errorId : undefined}
          onClick={handleClick}
          onKeyDown={handleKeyDown}
          class={cn(
            'ura-switch-track w-control-height h-6 rounded-pill border-0 bg-element-fill-selected aria-checked:bg-accent-solid inline-flex items-center justify-start aria-checked:justify-end shrink-0 cursor-pointer hover:bg-element-fill-hover aria-checked:hover:bg-accent-solid-hover focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring disabled:bg-bg-subtle disabled:cursor-not-allowed aria-busy:cursor-progress',
            !isBlocked() && 'ura-pressable',
          )}
        >
          <span
            ref={thumb}
            class={cn(
              'ura-switch-thumb block size-4 rounded-pill',
              props.disabled
                ? 'bg-fg-disabled'
                : props.checked
                  ? 'bg-accent-on-solid'
                  : 'bg-fg-primary',
            )}
          />
        </button>
      </div>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={hasError()}>
        <PrimitiveErrorNote id={errorId} message={props.error ?? ''} />
      </Show>
    </div>
  );

  createRenderEffect(
    () => String(props.checked),
    (checked) => {
      if (button.getAttribute('aria-checked') === checked) return;
      // Keep the read and ARIA write together so the flex alignment changes between measurements.
      // Include any in-flight translation, but measure layout separately from the track's press scale.
      const before = thumb.offsetLeft + currentTranslate(thumb).x;
      button.setAttribute('aria-checked', checked);
      const delta = before - thumb.offsetLeft;
      motionAnimate(
        thumb,
        { transform: [`translateX(${delta}px)`, 'translateX(0px)'] },
        { duration: 0.325, ease: [0.34, 1.56, 0.64, 1] },
      );
    },
  );
  onCleanup(() => stopMotion(thumb));

  return view;
}
