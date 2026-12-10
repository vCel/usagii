import type { JSX } from '@solidjs/web';
import { ChromeIconButton } from '../controls/ChromeIconButton';

/** Structural item contract rendered by {@link ActivityRailItem}. */
export interface ActivityRailItemEntry {
  readonly id: string;
  readonly label: string;
  readonly tooltip?: string;
  readonly shortcut?: string;
  readonly pressed: () => boolean;
  readonly icon: () => JSX.Element;
  readonly onClick: () => void;
}

/** Props for the internal {@link ActivityRailItem} button. */
export interface ActivityRailItemProps {
  readonly item: ActivityRailItemEntry;
}

/**
 * @primitive ActivityRailItem
 * @invariants
 * - Internal rail adapter for {@link ChromeIconButton}; preserves `data-rail-item`, accessible label, pressed state and shortcut metadata with no wrapper DOM.
 * - Owns no registry, drawer or feature state; the parent supplies a structural item and handles selection.
 * @consumers `<ActivityRail />`
 */
export function ActivityRailItem(props: ActivityRailItemProps): JSX.Element {
  return (
    <ChromeIconButton
      variant="rail"
      ariaLabel={props.item.label}
      icon={props.item.icon}
      pressed={props.item.pressed()}
      title={props.item.tooltip}
      railItemId={props.item.id}
      shortcut={props.item.shortcut}
      onClick={props.item.onClick}
    />
  );
}
