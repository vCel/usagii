import { createEffect, createSignal, getOwner } from 'solid-js';
import { canAnimate, currentTranslate, motionAnimate } from './animate';
import type { SpringPresetName } from './springs';

/** Attribute that marks an element as a FLIP-tracked list item. */
export const FLIP_ITEM_ATTR = 'data-flip-item';

/** Marks a {@link createFlipList} container so nested lists never double-animate each other's items. */
export const FLIP_LIST_ATTR = 'data-flip-list';

/** Options for {@link createFlipList}. */
export interface FlipListOptions {
  readonly spring?: SpringPresetName;
  /** Enter transform for newly added items (default: slight rise + scale). */
  readonly enterFrom?: string;
  /** Animate removed items out with a positioned ghost (default true). */
  readonly exitGhosts?: boolean;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

function onlyGhosts(nodes: NodeList): boolean {
  return (
    nodes.length > 0 &&
    [...nodes].every((n) => n instanceof HTMLElement && n.hasAttribute('data-motion-ghost'))
  );
}

function boxOf(el: HTMLElement): Box {
  return { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
}

/**
 * @primitive createFlipList
 * @invariants
 * - Returns a `ref` for a list container; every descendant marked `data-flip-item` whose closest
 *   `data-flip-list` is this container is tracked (nested lists are independent).
 * - Exit ghosts use the same `spring` as moves and enters.
 * - Reorders / neighbours shifting (add, close, label width change) glide via transform springs (FLIP).
 * - Added items fade/rise in; removed items leave an inert, absolutely positioned ghost that fades out.
 * - Layout positions use `offsetLeft/Top` (transform-free) and in-flight transforms are folded in, so
 *   interrupted moves never jump.
 * - No-op under reduced motion or without WAAPI.
 * @consumers `PaneTabBar`, `BrowserTabStrip`, `Tabs`, `ModelHarnessStrip`
 */
export function createFlipList(options: FlipListOptions = {}): (el: HTMLElement) => void {
  const spring = options.spring ?? 'soft';
  const enterFrom = options.enterFrom ?? 'translateY(4px) scale(0.92)';
  const exitGhosts = options.exitGhosts !== false;
  const hasOwner = getOwner() !== null;
  const [containerEl, setContainerEl] = createSignal<HTMLElement | null>(null);
  let fallbackCleanup: (() => void) | undefined;

  const attachContainer = (container: HTMLElement): (() => void) | undefined => {
    const boxes = new WeakMap<HTMLElement, Box>();
    // Nested lists own their own items: an item belongs to its closest FLIP container only.
    const owned = (node: HTMLElement): boolean =>
      node.closest(`[${FLIP_LIST_ATTR}]`) === container && !node.closest('[data-motion-ghost]');
    const items = (): HTMLElement[] =>
      [...container.querySelectorAll<HTMLElement>(`[${FLIP_ITEM_ATTR}]`)].filter(owned);
    const snapshot = (): void => {
      for (const item of items()) boxes.set(item, boxOf(item));
    };

    const spawnGhost = (node: HTMLElement, parent: Node, box: Box): void => {
      if (!(parent instanceof HTMLElement) || !parent.isConnected) return;
      // In a scrolling strip, a ghost past the new content edge would keep the old scroll width alive
      // (and pin scrollLeft) until it fades; let those tabs vanish instead.
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(parent) : null;
      const clips =
        style !== null && (style.overflowX !== 'visible' || style.overflowY !== 'visible');
      if (clips && (box.x + box.w > parent.scrollWidth || box.y + box.h > parent.scrollHeight)) {
        return;
      }
      const ghost = node.cloneNode(true) as HTMLElement;
      ghost.removeAttribute(FLIP_ITEM_ATTR);
      for (const withId of ghost.querySelectorAll('[id]')) withId.removeAttribute('id');
      ghost.removeAttribute('id');
      ghost.setAttribute('data-motion-ghost', 'true');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.setAttribute('inert', '');
      ghost.removeAttribute('role');
      Object.assign(ghost.style, {
        position: 'absolute',
        left: `${box.x}px`,
        top: `${box.y}px`,
        width: `${box.w}px`,
        height: `${box.h}px`,
        margin: '0',
        pointerEvents: 'none',
      });
      parent.appendChild(ghost);
      if (!canAnimate(ghost)) {
        ghost.remove();
        return;
      }
      void motionAnimate(
        ghost,
        { opacity: [1, 0], transform: ['none', 'scale(0.9)'] },
        { spring, settle: 'keep' },
      ).finished.then(() => ghost.remove());
    };

    const onMutations = (records: MutationRecord[]): void => {
      if (!canAnimate(container)) {
        snapshot();
        return;
      }
      if (exitGhosts) {
        for (const record of records) {
          for (const removed of record.removedNodes) {
            if (!(removed instanceof HTMLElement) || removed.hasAttribute('data-motion-ghost')) {
              continue;
            }
            const tracked = removed.hasAttribute(FLIP_ITEM_ATTR)
              ? [removed]
              : [...removed.querySelectorAll<HTMLElement>(`[${FLIP_ITEM_ATTR}]`)];
            for (const node of tracked) {
              // Items of a nested list are that list's to ghost.
              if (!boxes.has(node)) continue;
              // A reorder is a remove+insert of the same node: it's still in the list, so FLIP it, no ghost.
              if (container.contains(node)) continue;
              const box = boxes.get(node);
              if (box) spawnGhost(node, record.target, box);
            }
          }
        }
      }
      for (const item of items()) {
        const prev = boxes.get(item);
        const next = boxOf(item);
        boxes.set(item, next);
        if (!prev) {
          void motionAnimate(item, { opacity: [0, 1], transform: [enterFrom, 'none'] }, { spring });
          continue;
        }
        const live = currentTranslate(item);
        const dx = prev.x - next.x + live.x;
        const dy = prev.y - next.y + live.y;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
        void motionAnimate(
          item,
          { transform: [`translate(${dx}px, ${dy}px)`, 'none'] },
          { spring },
        );
      }
    };

    snapshot();
    if (typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver((records) => {
      const relevant = records.filter(
        (r) =>
          !(r.target instanceof HTMLElement && r.target.closest('[data-motion-ghost]')) &&
          !onlyGhosts(r.addedNodes) &&
          !onlyGhosts(r.removedNodes),
      );
      if (relevant.length > 0) onMutations(relevant);
    });
    observer.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'aria-selected', 'data-active'],
    });
    const resize =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => snapshot()) : null;
    resize?.observe(container);
    return () => {
      observer.disconnect();
      resize?.disconnect();
    };
  };

  if (hasOwner) {
    createEffect(
      () => containerEl(),
      (container) => {
        if (!container) return undefined;
        return attachContainer(container);
      },
    );
  }

  return (container: HTMLElement) => {
    container.setAttribute(FLIP_LIST_ATTR, '');
    if (hasOwner) {
      setContainerEl(container);
      return;
    }
    fallbackCleanup?.();
    fallbackCleanup = undefined;
    queueMicrotask(() => {
      if (container.isConnected) {
        fallbackCleanup = attachContainer(container);
      }
    });
  };
}
