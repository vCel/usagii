import type { JSX } from '@solidjs/web';
import { Button, type ButtonProps, type ButtonVariant } from '../../components/primitives/Button';

export type PillButtonVariant = ButtonVariant;
export type PillButtonSize = 'xs' | 'sm' | 'md' | 'lg';
export type PillButtonRadius = 'pill';

/**
 * Props for {@link PillButton}.
 */
export interface PillButtonProps extends Omit<ButtonProps, 'variant' | 'size' | 'radius'> {
  readonly variant?: 'primary' | 'secondary' | 'ghost' | 'destructive';
  readonly size?: PillButtonSize;
  readonly radius?: PillButtonRadius;
  readonly compact?: boolean;
}

/**
 * @primitive PillButton
 * @invariants
 * - Strictly enforces `9999px` pill geometry (`rounded-pill`) via the underlying `<Button />` primitive.
 * - Supports closed `size` (`xs` 24px, `sm` / `compact` 28px, `md` 32px default, `lg` 38px) and `iconOnly` square toolbar sizing, with opt-in `ripple` (off by default).
 * - Supports closed `primary`, `secondary`, `ghost`, and `destructive` variants with kinetic press feedback and zero raw literals.
 * @consumers Floating composer toolbar, DeviceEmulationBar, settings forms, ErrorBoundaryCard, confirmation modals
 */
export function PillButton(props: PillButtonProps): JSX.Element {
  return (
    <span class="inline-flex min-w-0 max-w-full" data-compact={props.compact ? 'true' : undefined}>
      <Button {...props} radius="pill" />
    </span>
  );
}
