import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';
import type { StandardButtonSize } from './Button';

/** Closed visual recipes for shell chrome icon buttons. */
export type ChromeIconButtonVariant = 'rail' | 'nav' | 'toolbar';

/** Props for {@link ChromeIconButton}. */
export interface ChromeIconButtonProps {
  /** Required accessible name; also used as the fallback tooltip. */
  readonly ariaLabel: string;
  readonly icon: () => JSX.Element;
  readonly variant: ChromeIconButtonVariant;
  /** Standardized square size (`sm` 28px, `md` 32px, `lg` 38px). Defaults per variant (`toolbar` → `sm`, `rail`/`nav` → `md`). */
  readonly size?: StandardButtonSize;
  readonly pressed?: boolean;
  /** Keep `aria-pressed` semantics without painting a persistent active background fill. */
  readonly quietPressed?: boolean;
  readonly title?: string;
  readonly disabled?: boolean;
  readonly class?: string;
  readonly ariaHasPopup?: 'menu' | 'listbox' | 'dialog';
  readonly ariaExpanded?: boolean;
  readonly ariaControls?: string;
  readonly railItemId?: string;
  readonly shortcut?: string;
  readonly ref?: (el: HTMLButtonElement) => void;
  readonly onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onPointerEnter?: JSX.EventHandlerUnion<HTMLButtonElement, PointerEvent>;
}

const BASE_CLASS =
  'ura-chrome-icon-btn inline-flex items-center justify-center border border-solid border-transparent bg-transparent hover:bg-element-fill-hover text-fg-secondary cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

const PRESSED_FILL_CLASS = 'aria-pressed:bg-element-fill-selected aria-pressed:text-fg-primary';

const DEFAULT_SIZE_BY_VARIANT: Readonly<Record<ChromeIconButtonVariant, StandardButtonSize>> = {
  rail: 'md',
  nav: 'md',
  toolbar: 'sm',
};

const SIZE_CLASS: Readonly<Record<StandardButtonSize, string>> = {
  sm: 'w-7 h-7 rounded-row',
  md: 'w-control-height h-control-height rounded-control',
  lg: 'ura-chrome-btn-lg rounded-control',
};

const VARIANT_CLASS: Readonly<Record<ChromeIconButtonVariant, string>> = {
  rail: 'p-0 shrink-0 leading-none font-label ura-icon-pressable',
  nav: 'font-label',
  toolbar: 'p-0 shrink-0 hover:text-fg-primary ura-icon-pressable',
};

/**
 * @primitive ChromeIconButton
 * @invariants
 * - Shared icon-only chrome button with three closed visual recipes (`rail`, `nav`, `toolbar`) and standardized `sm` (28px), `md` (32px), `lg` (38px) sizes (`data-size`).
 * - Defaults `toolbar` to `sm` (28px) and `rail`/`nav` to `md` (32px), preserving existing shell chrome metrics while exposing the unified size scale.
 * - Uses `rounded-control`, `--element-fill-*` hover/pressed states, the standard focus ring and `.ura-icon-pressable` only where the original recipe had it; zero feature or registry imports.
 * - `pressed` sets `aria-pressed`; it paints `--element-fill-selected` + `fg-primary` unless `quietPressed`, which keeps
 *   the `aria-pressed` semantics without a persistent active fill (hover fill only), e.g. the gliding sidebar toggle.
 * - Requires `ariaLabel`; renders one native button with no wrapper so layout and drag regions stay unchanged.
 * @consumers `<ActivityRailItem />`, `AppShell.tsx`, `<ThreadSidebar />`, `<InspectorTitlebarButton />`, `<WindowControls />`
 */
export function ChromeIconButton(props: ChromeIconButtonProps): JSX.Element {
  const resolvedSize = (): StandardButtonSize =>
    props.size ?? DEFAULT_SIZE_BY_VARIANT[props.variant];

  return (
    <button
      ref={props.ref}
      type="button"
      data-size={resolvedSize()}
      data-ripple={!props.disabled ? 'true' : undefined}
      data-rail-item={props.railItemId}
      data-shortcut={props.shortcut}
      aria-label={props.ariaLabel}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? 'true' : 'false'}
      aria-haspopup={props.ariaHasPopup}
      aria-expanded={props.ariaExpanded ? 'true' : 'false'}
      aria-controls={props.ariaControls}
      title={props.title ?? props.ariaLabel}
      disabled={props.disabled}
      onClick={props.onClick}
      onPointerEnter={props.onPointerEnter}
      class={cn(
        BASE_CLASS,
        !props.quietPressed && PRESSED_FILL_CLASS,
        SIZE_CLASS[resolvedSize()],
        VARIANT_CLASS[props.variant],
        props.class,
      )}
    >
      {props.icon()}
    </button>
  );
}
