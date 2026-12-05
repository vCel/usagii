import type { JSX } from 'solid-js';
import { Menu, type MenuItem, type MenuProps } from '../../components/primitives/Menu';

export type GlassMenuItem = MenuItem;
export type GlassMenuProps = MenuProps;

/**
 * @primitive GlassMenu
 * @invariants
 * - Flat translucent glass action menu (`8px` row radius grammar, `blur(24px)`, zero top bevel) with roving focus.
 * @consumers Toolbar overflow menus, thread context actions, model/harness menus
 */
export function GlassMenu(props: GlassMenuProps): JSX.Element {
  return <Menu variant="ghost" {...props} />;
}
