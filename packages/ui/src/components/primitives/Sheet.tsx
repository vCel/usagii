import type { JSX } from '@solidjs/web';
import { createEffect, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import {
  CloseIcon,
  createPrimitiveId,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
  usePrimitiveTranslate,
} from './shared';

/**
 * Props for {@link Sheet}.
 */
export interface SheetProps {
  readonly id?: string;
  readonly open: boolean;
  readonly title: JSX.Element;
  readonly description?: JSX.Element;
  readonly closeLabel?: string;
  readonly triggerEl?: HTMLElement | null;
  readonly closeOnEscape?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onClose: () => void;
  readonly actions?: JSX.Element;
  readonly children?: JSX.Element;
}

/**
 * Non-modal frosted floating side sheet that keeps background streaming and workspace controls interactive.
 */
export function Sheet(props: SheetProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const panelId = createPrimitiveId('sheet', props.id);
  const titleId = `${panelId}-title`;
  const descId = `${panelId}-description`;

  let wasOpen = false;
  let previousActive: HTMLElement | null = null;

  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;
  const resolvedCloseLabel = (): string =>
    props.closeLabel !== undefined && props.closeLabel.length > 0
      ? props.closeLabel
      : t('primitive.close');

  const handleClose = (): void => {
    props.onClose();
    const restoreTarget = props.triggerEl ?? previousActive;
    restoreTarget?.focus();
  };

  createEffect(
    () => ({ openNow: props.open, triggerEl: props.triggerEl }),
    ({ openNow, triggerEl }) => {
      if (openNow && !wasOpen) {
        previousActive =
          triggerEl ??
          (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      }
      wasOpen = openNow;

      if (!openNow) {
        return;
      }
      const handleKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape' && props.closeOnEscape !== false) {
          event.preventDefault();
          handleClose();
        }
      };
      document.addEventListener('keydown', handleKeyDown);
      return () => {
        document.removeEventListener('keydown', handleKeyDown);
      };
    },
  );

  return (
    <Show when={props.open}>
      <dialog
        id={panelId}
        open
        aria-modal="false"
        aria-labelledby={titleId}
        aria-describedby={props.description !== undefined ? descId : undefined}
        aria-disabled={props.disabled ? 'true' : undefined}
        aria-busy={props.loading ? 'true' : undefined}
        class={cn(
          'm-0 p-4 flex flex-col gap-2 rounded-floating border-glass-hairline border-solid backdrop-saturate-glass-floating shadow-floating text-fg-primary font-ui focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring',
          hasError()
            ? 'bg-safety-error-bg backdrop-blur-safety border-safety-error-border'
            : 'bg-glass-floating-bg backdrop-blur-glass-floating border-border-subtle',
        )}
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 id={titleId} class="m-0 text-body font-heading text-fg-primary">
            {props.title}
          </h3>
          <button
            type="button"
            aria-label={resolvedCloseLabel()}
            class="inline-flex items-center gap-2 min-h-control-height px-control-padding-inline py-control-padding-block rounded-pill bg-element-fill-rest border-glass-hairline border-solid border-border-strong text-body font-label text-fg-primary hover:bg-element-fill-hover active:bg-element-fill-selected active:scale-press active:duration-press active:ease-press focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring transition-transform duration-spring ease-spring cursor-pointer"
            onClick={handleClose}
          >
            <CloseIcon />
            <span>{resolvedCloseLabel()}</span>
          </button>
        </div>
        <div class="flex flex-col gap-2 max-h-screen overflow-y-auto scrollbar-ura pr-1">
          <Show when={props.description !== undefined}>
            <p id={descId} class="m-0 text-caption text-fg-secondary">
              {props.description}
            </p>
          </Show>
          <Show when={props.loading}>
            <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
          </Show>
          <Show when={props.error}>{(message) => <PrimitiveErrorNote message={message()} />}</Show>
          {props.children}
        </div>
        <Show when={props.actions !== undefined}>
          <div class="flex flex-wrap items-center justify-end gap-2 mt-1">{props.actions}</div>
        </Show>
      </dialog>
    </Show>
  );
}
