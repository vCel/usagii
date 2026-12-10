import type { JSX } from '@solidjs/web';
import { type Accessor, createSignal, For, onCleanup, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { IconButton } from '../controls/IconButton';
import { ArrowDown, ArrowUp, GripVertical } from '../icon';
import { createFlipList, motionAnimate } from '../motion';

/** Per-row helpers handed to {@link ReorderListProps.renderItem} and {@link ReorderListProps.trailing}. */
export interface ReorderItemRenderContext {
  readonly index: Accessor<number>;
  readonly isFirst: Accessor<boolean>;
  readonly isLast: Accessor<boolean>;
  readonly isDragging: Accessor<boolean>;
  readonly moveUp: () => void;
  readonly moveDown: () => void;
}

/** Props for {@link ReorderList}. */
export interface ReorderListProps<T> {
  /** Items in their current order. The list is controlled: it never reorders `items` itself. */
  readonly items: readonly T[];
  readonly getId: (item: T) => string;
  /** Called with the full next id order after one item moved by one or more slots. */
  readonly onReorder: (
    nextIds: readonly string[],
    movedId: string,
    fromIndex: number,
    toIndex: number,
  ) => void;
  readonly renderItem: (item: T, context: ReorderItemRenderContext) => JSX.Element;
  /** Optional trailing content after the move buttons (e.g. a visibility switch). */
  readonly trailing?: (item: T, context: ReorderItemRenderContext) => JSX.Element;
  readonly dragHandleLabel: (item: T, index: number) => string;
  readonly moveUpLabel?: (item: T, index: number) => string;
  readonly moveDownLabel?: (item: T, index: number) => string;
  /** Show the ↑/↓ move buttons (default true, requires the move labels). */
  readonly showMoveButtons?: boolean;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly class?: string;
  readonly itemClass?: string;
}

/**
 * @primitive ReorderList
 * @invariants
 * - Controlled, domain-free ordered list: it emits `onReorder(nextIds, movedId, from, to)` and renders whatever `items` it receives.
 * - Three equivalent reorder paths: pointer drag on the grip handle (midpoint crossing on transform-free
 *   `offsetTop` geometry), `ArrowUp`/`ArrowDown` on the focused handle, and optional ↑/↓ move buttons.
 * - Within one drag, repeated crossings are computed against the live in-drag order, so `onReorder`
 *   calls stay consistent even if the caller has not re-rendered `items` yet; the caller should still
 *   apply each emitted order (the last one wins). Keyboard and button moves read `items` directly.
 * - Neighbours glide with `createFlipList` (`soft`); the released row settles with `motionAnimate` (`snappy`);
 *   both are no-ops under reduced/instant motion.
 * - `disabled` locks every path. Window listeners are removed on release, cancel, blur and unmount.
 * - Rows use `8px` row geometry (`--ura-space-2` gaps); dragged rows follow `--ura-reorder-offset-y`.
 * @consumers `<UsageSettingsPanel />` (Settings › Usage meters); intended for `HarnessesPanel` and `HarnessPickerSettings`
 */
export function ReorderList<T>(props: ReorderListProps<T>): JSX.Element {
  const [draggingId, setDraggingId] = createSignal<string | null>(null);
  const [dragOffsetY, setDragOffsetY] = createSignal(0);
  const flipRef = createFlipList({ spring: 'soft', exitGhosts: false });
  let listEl: HTMLOListElement | undefined;
  let dragLastY = 0;
  let cleanupDragListeners: (() => void) | null = null;

  const ids = (): string[] => props.items.map((item) => props.getId(item));

  const itemEl = (id: string): HTMLElement | undefined =>
    Array.from(listEl?.querySelectorAll<HTMLElement>(':scope > [data-reorder-item-id]') ?? []).find(
      (el) => el.dataset.reorderItemId === id,
    );

  const reorder = (
    sourceId: string,
    toIndex: number,
    order: readonly string[] = ids(),
  ): boolean => {
    if (props.disabled) return false;
    const fromIndex = order.indexOf(sourceId);
    if (fromIndex < 0 || toIndex < 0 || toIndex >= order.length || fromIndex === toIndex) {
      return false;
    }
    const nextIds = [...order];
    nextIds.splice(fromIndex, 1);
    nextIds.splice(toIndex, 0, sourceId);
    props.onReorder(nextIds, sourceId, fromIndex, toIndex);
    return true;
  };

  const moveBy = (id: string, direction: -1 | 1): void => {
    reorder(id, ids().indexOf(id) + direction);
  };

  const endDrag = (animateSettle = false): void => {
    const activeId = draggingId();
    const lastDy = dragOffsetY();
    cleanupDragListeners?.();
    cleanupDragListeners = null;
    setDraggingId(null);
    setDragOffsetY(0);
    if (animateSettle && activeId && Math.abs(lastDy) > 1) {
      const settledEl = itemEl(activeId);
      if (settledEl) {
        motionAnimate(
          settledEl,
          { transform: [`translateY(${Math.round(lastDy)}px)`, 'translateY(0px)'] },
          { spring: 'snappy' },
        );
      }
    }
  };
  // On unmount only remove the window listeners: the drag signals die with the component, and
  // writing them during disposal is a dev-mode error.
  onCleanup(() => {
    cleanupDragListeners?.();
    cleanupDragListeners = null;
  });

  const startDrag = (id: string, startY: number): void => {
    endDrag();
    dragLastY = startY;
    setDraggingId(id);
    setDragOffsetY(0);
    // Order as the pointer has moved it, so repeated crossings within one drag stay consistent
    // even before the parent re-renders `items`.
    let liveOrder = ids();

    const onMove = (event: PointerEvent): void => {
      if (draggingId() !== id || !listEl) return;
      setDragOffsetY(event.clientY - dragLastY);
      const pointerInListY = event.clientY - listEl.getBoundingClientRect().top;
      const srcIdx = liveOrder.indexOf(id);
      if (srcIdx < 0) return;
      for (const el of Array.from(
        listEl.querySelectorAll<HTMLElement>(':scope > [data-reorder-item-id]'),
      )) {
        const targetId = el.dataset.reorderItemId;
        if (!targetId || targetId === id) continue;
        const dstIdx = liveOrder.indexOf(targetId);
        if (dstIdx < 0) continue;
        // Transform-free layout geometry, so mid-FLIP neighbours never cause swap oscillation.
        const midY = el.offsetTop + el.offsetHeight / 2;
        if (
          (srcIdx < dstIdx && pointerInListY > midY) ||
          (srcIdx > dstIdx && pointerInListY < midY)
        ) {
          const beforeTop = itemEl(id)?.offsetTop;
          const before = ids().join();
          if (reorder(id, dstIdx, liveOrder)) {
            liveOrder = [...liveOrder];
            liveOrder.splice(srcIdx, 1);
            liveOrder.splice(dstIdx, 0, id);
          }
          const afterTop = itemEl(id)?.offsetTop;
          if (beforeTop !== undefined && afterTop !== undefined && before !== ids().join()) {
            dragLastY += afterTop - beforeTop;
            setDragOffsetY(event.clientY - dragLastY);
          }
          break;
        }
      }
    };
    const onUp = (): void => endDrag(true);

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
    cleanupDragListeners = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
    };
  };

  return (
    <ol
      ref={(el) => {
        listEl = el;
        flipRef(el);
      }}
      class={cn('ura-reorder-list', props.class)}
      aria-label={props.ariaLabel}
    >
      <For each={props.items}>
        {(item, index) => {
          const id = (): string => props.getId(item);
          const isDragging = (): boolean => draggingId() === id();
          const context: ReorderItemRenderContext = {
            index,
            isFirst: () => index() === 0,
            isLast: () => index() === props.items.length - 1,
            isDragging,
            moveUp: () => moveBy(id(), -1),
            moveDown: () => moveBy(id(), 1),
          };
          const showMoves = (): boolean =>
            props.showMoveButtons !== false &&
            props.moveUpLabel !== undefined &&
            props.moveDownLabel !== undefined;
          return (
            <li
              class={cn('ura-reorder-item', props.itemClass)}
              data-reorder-item-id={id()}
              data-flip-item={isDragging() ? undefined : ''}
              data-dragging={isDragging() ? 'true' : undefined}
              style={isDragging() ? { '--ura-reorder-offset-y': `${dragOffsetY()}px` } : undefined}
            >
              <div class="ura-reorder-row">
                <button
                  type="button"
                  class="ura-reorder-handle"
                  disabled={props.disabled}
                  aria-label={props.dragHandleLabel(item, index())}
                  title={props.dragHandleLabel(item, index())}
                  onPointerDown={(event) => {
                    if (props.disabled || event.button !== 0) return;
                    event.preventDefault();
                    startDrag(id(), event.clientY);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowUp') {
                      event.preventDefault();
                      moveBy(id(), -1);
                    } else if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      moveBy(id(), 1);
                    }
                  }}
                >
                  <GripVertical class="stroke-icon w-4 h-4" aria-hidden="true" />
                </button>
                <div class="ura-reorder-body">{props.renderItem(item, context)}</div>
                <Show when={showMoves() || props.trailing}>
                  <div class="ura-reorder-actions">
                    <Show when={showMoves()}>
                      <IconButton
                        size="xs"
                        radius="row"
                        variant="ghost"
                        ariaLabel={props.moveUpLabel?.(item, index()) ?? ''}
                        disabled={props.disabled || context.isFirst()}
                        icon={<ArrowUp class="stroke-icon w-4 h-4" aria-hidden="true" />}
                        onClick={() => context.moveUp()}
                      />
                      <IconButton
                        size="xs"
                        radius="row"
                        variant="ghost"
                        ariaLabel={props.moveDownLabel?.(item, index()) ?? ''}
                        disabled={props.disabled || context.isLast()}
                        icon={<ArrowDown class="stroke-icon w-4 h-4" aria-hidden="true" />}
                        onClick={() => context.moveDown()}
                      />
                    </Show>
                    {props.trailing?.(item, context)}
                  </div>
                </Show>
              </div>
            </li>
          );
        }}
      </For>
    </ol>
  );
}
