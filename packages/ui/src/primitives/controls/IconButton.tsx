import type { JSX } from '@solidjs/web';
import { Button } from '../../components/primitives/Button';
import { cn } from '../../lib/cn';

export type IconButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive';
export type IconButtonSize = 'xs' | 'sm' | 'md' | 'lg';
export type IconButtonRadius = 'pill' | 'row';

/** Props for {@link IconButton}. */
export interface IconButtonProps {
  /** Required accessible name announced to screen readers and shown as fallback tooltip. */
  readonly ariaLabel: string;
  readonly icon: JSX.Element;
  readonly variant?: IconButtonVariant;
  readonly size?: IconButtonSize;
  readonly radius?: IconButtonRadius;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly title?: string;
  readonly dataTooltip?: string;
  readonly id?: string;
  readonly class?: string;
  readonly ariaHasPopup?: 'menu' | 'listbox' | 'dialog';
  readonly ariaExpanded?: boolean;
  readonly ariaControls?: string;
  readonly ref?: (el: HTMLButtonElement) => void;
  readonly onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onMouseDown?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onKeyDown?: JSX.EventHandlerUnion<HTMLButtonElement, KeyboardEvent>;
}

/**
 * @primitive IconButton
 * @invariants
 * - Equal-dimension (`w === h`, `p-0`, even px `24/28/32/36px`, constant `1px solid transparent` border) icon-only button backed by `<Button iconOnly />` with closed semantic `size` and `variant` props.
 * - Uses `.ura-icon-pressable`: the outer button hit-box stays stationary while only the inner `<svg>` (`display: block`, permanent `translate3d(0, 0, 0) scale(1)` layer) scales with pixel-aligned ratios (`1.125` / `0.9375` at 16px; `1.1428` / `0.857` at 14px/`xs`).
 * - Requires `ariaLabel` so icon-only triggers are never unlabeled for assistive technology.
 * - Merges caller layout overrides cleanly via `cn()` without breaking pill (`9999px`) or row (`8px`) geometry.
 * @consumers Titlebar & sidebar actions, composer dock, pane toolbars, inspector & settings headers
 */
export function IconButton(props: IconButtonProps): JSX.Element {
  return (
    <Button
      id={props.id}
      ref={props.ref}
      iconOnly
      variant={props.variant ?? 'ghost'}
      size={props.size ?? 'sm'}
      radius={props.radius ?? 'pill'}
      ariaLabel={props.ariaLabel}
      title={props.dataTooltip ? undefined : (props.title ?? props.ariaLabel)}
      dataTooltip={props.dataTooltip}
      ariaPressed={props.active}
      ariaHasPopup={props.ariaHasPopup}
      ariaExpanded={props.ariaExpanded}
      ariaControls={props.ariaControls}
      disabled={props.disabled}
      loading={props.loading}
      onClick={props.onClick}
      onMouseDown={props.onMouseDown}
      onKeyDown={props.onKeyDown}
      class={cn('p-0 shrink-0 ura-icon-pressable', props.class)}
    >
      {props.icon}
    </Button>
  );
}
