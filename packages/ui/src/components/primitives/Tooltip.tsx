import type { JSX } from '@solidjs/web';
import { createSignal, createTrackedEffect, onCleanup, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import {
  clampFloatingPopover,
  createPrimitiveId,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
} from './shared';

/**
 * Trigger event handlers and ARIA attributes injected by {@link Tooltip} into its child render prop.
 */
export interface TooltipTriggerProps {
  readonly 'aria-describedby': string | undefined;
  readonly onMouseEnter: () => void;
  readonly onMouseLeave: () => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
}

/**
 * Props for {@link Tooltip}.
 */
export interface TooltipProps {
  readonly id?: string;
  readonly content: JSX.Element;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly defaultOpen?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly locale?: SupportedLocale;
  readonly children: (triggerProps: TooltipTriggerProps) => JSX.Element;
}

/**
 * Frosted floating tooltip primitive linked to its trigger via `aria-describedby` while open.
 */
export function Tooltip(props: TooltipProps): JSX.Element {
  const tooltipId = createPrimitiveId('tooltip', props.id);
  const [uncontrolledOpen, setUncontrolledOpen] = createSignal(Boolean(props.defaultOpen));

  const isControlled = (): boolean => props.open !== undefined;
  const isOpen = (): boolean => {
    if (props.disabled) {
      return false;
    }
    return isControlled() ? Boolean(props.open) : uncontrolledOpen();
  };
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;

  const setOpen = (next: boolean): void => {
    if (props.disabled || next === isOpen()) {
      return;
    }
    if (!isControlled()) {
      setUncontrolledOpen(next);
    }
    props.onOpenChange?.(next);
  };

  createTrackedEffect(() => {
    if (!isOpen()) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    onCleanup(() => {
      document.removeEventListener('keydown', handleKeyDown);
    });
  });

  // Getter keeps Solid JSX spread `{...triggerProps}` reactive to `isOpen()`.
  const triggerProps: TooltipTriggerProps = {
    get 'aria-describedby'(): string | undefined {
      return isOpen() ? tooltipId : undefined;
    },
    onMouseEnter: () => setOpen(true),
    onMouseLeave: () => setOpen(false),
    onFocus: () => setOpen(true),
    onBlur: () => setOpen(false),
  };

  return (
    <div class="inline-flex flex-col items-start gap-2 font-ui">
      {props.children(triggerProps)}
      <Show when={isOpen()}>
        <div
          ref={(el) => clampFloatingPopover(el)}
          id={tooltipId}
          role="tooltip"
          class={cn(
            'rounded-floating border-glass-hairline border-solid backdrop-saturate-glass-floating shadow-floating px-3 py-1 text-caption font-ui',
            hasError()
              ? 'bg-safety-error-bg backdrop-blur-safety border-safety-error-border text-safety-error-fg'
              : 'ura-glass-tooltip bg-glass-floating-bg backdrop-blur-glass-floating border-border-subtle text-fg-primary',
          )}
        >
          {props.content}
        </div>
      </Show>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error}>{(message) => <PrimitiveErrorNote message={message()} />}</Show>
    </div>
  );
}
