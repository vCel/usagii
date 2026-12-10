import type { JSX } from '@solidjs/web';
import { createMemo, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import type { DrawerId, DrawerRegistry } from '../../registries/drawerRegistry';
import { ActivityRailItem } from './ActivityRailItem';

/** Optional non-drawer action item rendered in the primary {@link ActivityRail} group. */
export interface ActivityRailActionItem {
  readonly id: string;
  readonly label: string;
  readonly tooltip?: string;
  readonly shortcut?: string;
  readonly order?: number;
  readonly pressed: () => boolean;
  readonly icon: () => JSX.Element;
  readonly onClick: () => void;
}

/** Props for {@link ActivityRail}. */
export interface ActivityRailProps {
  readonly ariaLabel?: string;
  readonly registry?: DrawerRegistry;
  readonly extraItems?: readonly ActivityRailActionItem[];
  readonly activeDrawerId: DrawerId | null;
  readonly drawerOpen: boolean;
  readonly onSelectDrawer: (id: DrawerId) => void;
  readonly topSlot?: JSX.Element;
  readonly bottomSlot?: JSX.Element;
  readonly class?: string;
}

/**
 * @primitive ActivityRail
 * @invariants
 * - Fixed `56px` (`w-rail`) outer vertical icon rail framing the recessed `--ura-bg-surface` shell.
 * - Renders `topSlot` (workspace emblem), primary icons from `DrawerRegistry` (plus optional `extraItems` sorted by `order`), and `bottomSlot` (quota rings / profile / settings).
 * - Delegates per-item button chrome to internal `ActivityRailItem`; registry and slot content stay caller-owned.
 * @consumers `<WorkspaceShell />`, `DrawerRegistry`, `AppShell.tsx`
 */
export function ActivityRail(props: ActivityRailProps): JSX.Element {
  const combinedItems = createMemo(() => {
    const drawerEntries = (props.registry?.list() ?? []).map((entry) => ({
      id: entry.id,
      label: entry.label,
      tooltip: entry.label,
      shortcut: entry.shortcut,
      order: entry.order ?? Number.MAX_SAFE_INTEGER,
      pressed: () => props.drawerOpen && props.activeDrawerId === entry.id,
      icon: entry.icon,
      onClick: () => props.onSelectDrawer(entry.id),
    }));

    const actionEntries = (props.extraItems ?? []).map((entry) => ({
      id: entry.id,
      label: entry.label,
      tooltip: entry.tooltip ?? entry.label,
      shortcut: entry.shortcut,
      order: entry.order ?? Number.MAX_SAFE_INTEGER,
      pressed: entry.pressed,
      icon: entry.icon,
      onClick: entry.onClick,
    }));

    return [...drawerEntries, ...actionEntries].sort((a, b) => a.order - b.order);
  });

  return (
    <nav
      data-activity-rail="true"
      aria-label={props.ariaLabel ?? 'Workspace navigation'}
      class={cn(
        'relative z-30 w-rail h-full min-h-0 shrink-0 flex flex-col items-center justify-between px-2 bg-bg-surface select-none',
        props.class,
      )}
    >
      <div class="flex flex-col items-center gap-1">
        <Show when={props.topSlot}>{(slot) => slot()}</Show>
        <For each={combinedItems()}>{(item) => <ActivityRailItem item={item} />}</For>
      </div>

      <Show when={props.bottomSlot}>
        {(slot) => <div class="flex flex-col items-center gap-1">{slot()}</div>}
      </Show>
    </nav>
  );
}
