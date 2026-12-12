import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show } from 'solid-js';
import {
  createPrimitiveId,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
} from '../../components/primitives/shared';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { createPopoverBloom, PopoverPortal } from './PopoverPortal';

const DEFAULT_TOOLTIP_MAX_WIDTH_PX = 280;
const DEFAULT_TOOLTIP_OFFSET_PX = 8;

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
  /** Preferred side relative to the trigger (`'up'` default, auto-flips to avoid clipping). */
  readonly placement?: 'up' | 'down' | 'left';
  /** Cross-axis alignment relative to the trigger (`'center'` default). */
  readonly align?: 'start' | 'center' | 'end';
  /** Maximum tooltip width in pixels before text wraps (`280` default; always clamped to viewport). */
  readonly maxWidth?: number;
  /** Gap in pixels between the trigger and the tooltip (`8` default). */
  readonly offsetPx?: number;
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
 * @primitive Tooltip
 * @invariants
 * - Mounts its `role="tooltip"` surface through {@link PopoverPortal} + {@link createPopoverBloom} so opening
 *   never shifts layout, flips cleanly within viewport bounds, and plays an interruptible `snappy`-spring origin
 *   bloom (scale `0.9 → 1` anchored to the trigger, retained inert exit on close, reduced-motion aware).
 * - Enforces `rounded-row` (`8px`) frosted glass styling, `pointer-events: none`, a viewport-clamped `maxWidth`
 *   (default `280px`), and `whitespace-normal` + `overflow-wrap: anywhere` so long text or unbroken tokens wrap
 *   and never overflow the surface.
 * - Links to its trigger via reactive `aria-describedby` while open and dismisses on `Escape`.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers Any trigger needing rich JSX tooltip content, `packages/ui/src/dev/kit/docs/overlays.tsx`
 */
export function Tooltip(props: TooltipProps): JSX.Element {
  const tooltipId = createPrimitiveId('tooltip', props.id);
  const [uncontrolledOpen, setUncontrolledOpen] = createSignal(Boolean(props.defaultOpen));
  const [anchorEl, setAnchorEl] = createSignal<HTMLElement | undefined>();
  const [panelEl, setPanelEl] = createSignal<HTMLElement | undefined>();

  const isControlled = (): boolean => props.open !== undefined;
  const isOpen = (): boolean => {
    if (props.disabled) {
      return false;
    }
    return isControlled() ? Boolean(props.open) : uncontrolledOpen();
  };
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;
  const bloom = createPopoverBloom(isOpen);

  createEffect(bloom.present, (present) => {
    if (!present) {
      setPanelEl(undefined);
    }
  });

  const setOpen = (next: boolean): void => {
    if (props.disabled || next === isOpen()) {
      return;
    }
    if (!isControlled()) {
      setUncontrolledOpen(next);
    }
    props.onOpenChange?.(next);
  };

  createEffect(isOpen, (open) => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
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
      <span ref={(el) => setAnchorEl(el)} class="inline-flex items-center">
        {props.children(triggerProps)}
      </span>
      <PopoverPortal
        open={isOpen()}
        anchorEl={anchorEl}
        panelEl={panelEl}
        placement={props.placement ?? 'up'}
        align={props.align ?? 'center'}
        offsetPx={props.offsetPx ?? DEFAULT_TOOLTIP_OFFSET_PX}
        maxWidthPx={props.maxWidth ?? DEFAULT_TOOLTIP_MAX_WIDTH_PX}
        bloom={bloom}
        bloomSpring="snappy"
      >
        <div
          ref={(el) => setPanelEl(el)}
          id={tooltipId}
          role="tooltip"
          class={cn(
            'ura-popover-portal-surface pointer-events-none select-none rounded-row border-glass-hairline border-solid backdrop-saturate-glass-floating shadow-floating px-3 py-1.5 text-caption font-ui whitespace-normal',
            hasError()
              ? 'ura-glass-tooltip bg-safety-error-bg backdrop-blur-safety border-safety-error-border text-safety-error-fg'
              : 'ura-glass-tooltip bg-glass-floating-bg backdrop-blur-glass-floating border-border-subtle text-fg-primary',
          )}
        >
          {props.content}
        </div>
      </PopoverPortal>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error}>{(message) => <PrimitiveErrorNote message={message()} />}</Show>
    </div>
  );
}
