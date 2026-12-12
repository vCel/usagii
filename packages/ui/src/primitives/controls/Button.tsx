import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import {
  createPrimitiveId,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
  SpinnerIcon,
} from '../../components/primitives/shared';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';

/**
 * Visual variant of {@link Button}.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive';

/**
 * Semantic tone modifier for secondary/ghost {@link Button} triggers.
 */
export type ButtonTone = 'default' | 'info';

/**
 * Standard button size scale shared across button primitives (`sm` 28px, `md` 32px default, `lg` 38px).
 */
export type StandardButtonSize = 'sm' | 'md' | 'lg';

/** Ordered list of standard button sizes for tooling and showcases. */
export const STANDARD_BUTTON_SIZES: readonly StandardButtonSize[] = ['sm', 'md', 'lg'];

/**
 * Desktop height & padding scale of {@link Button} (kit spec: XS 24px dense inline, SM 28px, MD 32px default, LG 38px).
 */
export type ButtonSize = 'xs' | StandardButtonSize;

/**
 * Semantic radius contract of {@link Button} (`pill` = 9999px standalone control, `row` = 8px stacked list row).
 */
export type ButtonRadius = 'pill' | 'row';

/**
 * Props for {@link Button}.
 */
export interface ButtonProps {
  readonly variant?: ButtonVariant;
  readonly tone?: ButtonTone;
  readonly size?: ButtonSize;
  readonly radius?: ButtonRadius;
  readonly fullWidth?: boolean;
  readonly leadingIcon?: JSX.Element;
  readonly trailingIcon?: JSX.Element;
  /** Click ring burst (`data-ripple="true"`). Enabled by default; pass `false` to opt out. */
  readonly ripple?: boolean;
  readonly shine?: boolean;
  readonly type?: 'button' | 'submit' | 'reset';
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly compact?: boolean;
  readonly iconOnly?: boolean;
  readonly title?: string;
  readonly dataTooltip?: string;
  readonly class?: string;
  readonly onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onMouseDown?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onMouseEnter?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onMouseLeave?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onFocus?: JSX.EventHandlerUnion<HTMLButtonElement, FocusEvent>;
  readonly onBlur?: JSX.EventHandlerUnion<HTMLButtonElement, FocusEvent>;
  readonly onKeyDown?: JSX.EventHandlerUnion<HTMLButtonElement, KeyboardEvent>;
  readonly ariaLabel?: string;
  readonly ariaDescribedBy?: string;
  readonly 'aria-describedby'?: string;
  readonly ariaHasPopup?: 'menu' | 'listbox' | 'dialog';
  readonly ariaExpanded?: boolean;
  readonly ariaControls?: string;
  readonly ariaPressed?: boolean;
  readonly id?: string;
  readonly ref?: (el: HTMLButtonElement) => void;
  readonly children?: JSX.Element;
}

const SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  xs: 'ura-btn-xs',
  sm: 'ura-btn-sm ura-btn-compact',
  md: 'ura-btn-md',
  lg: 'ura-btn-lg',
};

const VARIANT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  primary:
    'border-transparent bg-accent-solid font-heading text-accent-on-solid hover:bg-accent-solid-hover active:bg-accent-solid-hover',
  secondary:
    'border-transparent bg-bg-elevated shadow-floating text-fg-primary hover:bg-element-fill-hover active:bg-element-fill-selected aria-pressed:bg-accent-subtle aria-pressed:text-accent-fg aria-invalid:border-safety-error-border aria-invalid:text-safety-error-fg',
  ghost:
    'border-transparent bg-transparent text-fg-primary hover:bg-element-fill-hover active:bg-element-fill-selected aria-pressed:bg-accent-subtle aria-pressed:text-accent-fg aria-invalid:border-safety-error-border aria-invalid:text-safety-error-fg',
  destructive:
    'border-transparent bg-safety-error-bg text-safety-error-fg hover:bg-safety-error-solid hover:text-safety-error-on-solid',
};

function opticalPaddingClass(
  size: ButtonSize,
  iconOnly: boolean,
  hasLeading: boolean,
  hasTrailing: boolean,
): string {
  if (iconOnly) return 'p-0';
  const compact = size === 'xs' || size === 'sm';
  if (hasLeading && hasTrailing) return compact ? 'px-2.5' : 'px-3';
  if (hasLeading) return compact ? 'pl-2.5 pr-3.5' : 'pl-3 pr-4';
  if (hasTrailing) return compact ? 'pl-3.5 pr-2.5' : 'pl-4 pr-3';
  return compact ? 'px-3.5' : 'px-4';
}

/**
 * @primitive Button
 * @invariants
 * - Canonical home in `packages/ui/src/primitives/controls/Button.tsx` (`components/primitives/Button.tsx` re-exports it).
 * - Pill-shaped action trigger (`rounded-pill` default, `rounded-control` when `radius="row"`) with `xs` (24px), `sm` (28px), `md` (32px default), and `lg` (38px) scale.
 * - Optical asymmetric padding (`pl-2.5 pr-3.5` / `pl-3 pr-4` leading icon, `pl-3.5 pr-2.5` / `pl-4 pr-3` trailing icon, symmetric `px-3.5` / `px-4` text-only, equal `w === h` + `p-0` icon-only) with `gap-1.5` and `leading-none`, merged via `cn()`.
 * - Borderless tonal grammar: `secondary` uses elevated surface + floating shadow; `destructive` uses borderless soft safety-error fill transitioning to solid on hover.
 * - Kinetic click feedback (`.ura-btn-kinetic` spring press/rebound + `data-ripple="true"` click ring burst) is on by default unless `ripple={false}`.
 * @consumers `<PillButton />`, `<IconButton />`, dialogs, onboarding/setup actions, inspector actions, confirmation prompts
 */
export function Button(props: ButtonProps): JSX.Element {
  const errorId = createPrimitiveId('button-error');

  const variant = (): ButtonVariant => props.variant ?? 'secondary';
  const resolvedSize = (): ButtonSize => props.size ?? (props.compact ? 'sm' : 'md');
  const radius = (): ButtonRadius => props.radius ?? 'pill';
  const isBlocked = (): boolean => Boolean(props.disabled || props.loading);
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;
  const hasLeading = (): boolean => Boolean(props.leadingIcon || props.loading);
  const hasTrailing = (): boolean => Boolean(props.trailingIcon);

  const describedBy = (): string | undefined => {
    const ids: string[] = [];
    const customDescribedBy = props.ariaDescribedBy ?? props['aria-describedby'];
    if (customDescribedBy !== undefined && customDescribedBy.length > 0) {
      ids.push(customDescribedBy);
    }
    if (hasError()) {
      ids.push(errorId);
    }
    return ids.length > 0 ? ids.join(' ') : undefined;
  };

  const handleClick: JSX.EventHandler<HTMLButtonElement, MouseEvent> = (event) => {
    if (isBlocked()) {
      event.preventDefault();
      return;
    }
    const handler = props.onClick;
    if (typeof handler === 'function') {
      handler(event);
    } else if (Array.isArray(handler)) {
      handler[0](handler[1], event);
    }
  };

  const handleKeyDown: JSX.EventHandler<HTMLButtonElement, KeyboardEvent> = (event) => {
    if (isBlocked() && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      return;
    }
    const handler = props.onKeyDown;
    if (typeof handler === 'function') {
      handler(event);
    } else if (Array.isArray(handler)) {
      handler[0](handler[1], event);
    }
  };

  return (
    <div
      class={cn(
        'inline-flex flex-col items-start gap-2',
        props.compact && 'min-w-0 max-w-full',
        props.fullWidth && 'w-full min-w-0',
      )}
    >
      <button
        id={props.id}
        ref={props.ref}
        type={props.type ?? 'button'}
        title={props.title}
        data-tooltip={props.dataTooltip}
        data-variant={variant()}
        data-tone={props.tone && props.tone !== 'default' ? props.tone : undefined}
        data-size={resolvedSize()}
        data-radius={radius()}
        data-ripple={props.ripple !== false && !isBlocked() ? 'true' : undefined}
        disabled={Boolean(props.disabled)}
        aria-busy={props.loading ? 'true' : undefined}
        aria-invalid={hasError() ? 'true' : undefined}
        aria-label={props.ariaLabel}
        aria-describedby={describedBy()}
        aria-haspopup={props.ariaHasPopup}
        aria-expanded={
          props.ariaExpanded === undefined ? undefined : props.ariaExpanded ? 'true' : 'false'
        }
        aria-controls={props.ariaControls}
        aria-pressed={
          props.ariaPressed === undefined ? undefined : props.ariaPressed ? 'true' : 'false'
        }
        onClick={handleClick}
        onMouseDown={props.onMouseDown}
        onMouseEnter={props.onMouseEnter}
        onMouseLeave={props.onMouseLeave}
        onFocus={props.onFocus}
        onBlur={props.onBlur}
        onKeyDown={handleKeyDown}
        class={cn(
          'relative overflow-hidden inline-flex items-center justify-center gap-1.5 h-control-height border border-solid font-ui font-label text-body leading-none cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring disabled:bg-element-fill-rest disabled:text-fg-muted disabled:cursor-not-allowed aria-busy:cursor-progress',
          radius() === 'row' ? 'rounded-control' : 'rounded-pill',
          props.fullWidth && 'w-full',
          SIZE_CLASSES[resolvedSize()],
          opticalPaddingClass(resolvedSize(), Boolean(props.iconOnly), hasLeading(), hasTrailing()),
          props.iconOnly && 'ura-btn-icon-only',
          props.shine && 'ura-btn-shine',
          VARIANT_CLASSES[variant()],
          props.tone === 'info' && variant() === 'secondary' && 'ura-btn-tone-info',
          !isBlocked() && (props.iconOnly ? 'ura-icon-pressable' : 'ura-btn-kinetic ura-pressable'),
          props.class,
        )}
      >
        <Show when={props.loading}>
          <SpinnerIcon />
        </Show>
        <Show when={!props.loading && props.leadingIcon}>
          <span class="inline-flex items-center justify-center shrink-0" aria-hidden="true">
            {props.leadingIcon}
          </span>
        </Show>
        <Show when={props.children !== undefined}>
          <span class="inline-flex items-center justify-center gap-1.5 leading-none">
            {props.children}
          </span>
        </Show>
        <Show when={props.trailingIcon}>
          <span class="inline-flex items-center justify-center shrink-0" aria-hidden="true">
            {props.trailingIcon}
          </span>
        </Show>
      </button>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingLabel} locale={props.locale} />
      </Show>
      <Show when={hasError()}>
        <PrimitiveErrorNote id={errorId} message={props.error ?? ''} />
      </Show>
    </div>
  );
}
