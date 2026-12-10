import type { JSX } from '@solidjs/web';
import { Menu, type MenuItem, type MenuProps } from '../../components/primitives/Menu';

export type GlassMenuItem = MenuItem;
export type GlassMenuVariant = 'default' | 'ghost';
export type GlassMenuAlign = 'start' | 'end';

export interface GlassMenuProps extends Omit<MenuProps, 'variant' | 'align'> {
  readonly variant?: GlassMenuVariant;
  readonly align?: GlassMenuAlign;
}

/**
 * @primitive GlassMenu
 * @invariants
 * - Flat translucent glass action menu (`8px` row radius grammar, `blur(24px)`, zero top bevel) with roving focus.
 * - Closed semantic `variant` and `align` unions statically traceable by `@shadcn/lint`.
 * @consumers Toolbar overflow menus, thread context actions, model/harness menus
 */
export function GlassMenu(props: GlassMenuProps): JSX.Element {
  return <Menu variant="ghost" {...props} />;
}
