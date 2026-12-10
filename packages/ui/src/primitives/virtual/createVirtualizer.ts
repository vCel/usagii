/**
 * @primitive createVirtualizer
 * @invariants
 * - Domain-free Solid 2.0 virtual list hook built directly on `@tanstack/virtual-core` (zero Solid 1.x adapter dependency).
 * - Reconciles virtual item slices through a Solid 2.0 `createStore` + `reconcile` so unchanged rows keep DOM identity.
 * - Cleans up scroll/resize observers on owner disposal via `createEffect` cleanup.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers `Timeline.tsx`, future virtualized File Explorer, Git History, and Diff Walkthrough lists
 */
import {
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type PartialKeys,
  Virtualizer,
  type VirtualizerOptions,
} from '@tanstack/virtual-core';
import { createEffect, createSignal, createStore, merge, reconcile } from 'solid-js';

export type SolidVirtualizerOptions<
  TScrollElement extends Element,
  TItemElement extends Element,
> = PartialKeys<
  VirtualizerOptions<TScrollElement, TItemElement>,
  'observeElementRect' | 'observeElementOffset' | 'scrollToFn'
>;

export function createVirtualizer<
  TScrollElement extends Element,
  TItemElement extends Element = Element,
>(
  options: SolidVirtualizerOptions<TScrollElement, TItemElement>,
): Virtualizer<TScrollElement, TItemElement> {
  const resolvedOptions = merge(
    {
      observeElementRect,
      observeElementOffset,
      scrollToFn: elementScroll,
    },
    options,
  ) as VirtualizerOptions<TScrollElement, TItemElement>;

  const instance = new Virtualizer<TScrollElement, TItemElement>(resolvedOptions);
  const [virtualItems, setVirtualItems] = createStore(instance.getVirtualItems());
  const [totalSize, setTotalSize] = createSignal(instance.getTotalSize());

  const syncFromInstance = (): void => {
    setVirtualItems(reconcile(instance.getVirtualItems(), 'key'));
    setTotalSize(instance.getTotalSize());
  };

  const handler: ProxyHandler<Virtualizer<TScrollElement, TItemElement>> = {
    get(target, prop, receiver) {
      if (prop === 'getVirtualItems') {
        return () => virtualItems;
      }
      if (prop === 'getTotalSize') {
        return () => totalSize();
      }
      return Reflect.get(target, prop, receiver);
    },
  };

  const virtualizer = new Proxy(instance, handler);

  const applyOptions = (snapshot: VirtualizerOptions<TScrollElement, TItemElement>): void => {
    instance.setOptions({
      ...snapshot,
      onChange: (inst, sync) => {
        syncFromInstance();
        options.onChange?.(inst, sync);
      },
    });
    instance._willUpdate();
    syncFromInstance();
  };

  createEffect(
    () => undefined,
    () => {
      const cleanup = instance._didMount();
      instance._willUpdate();
      syncFromInstance();
      return cleanup;
    },
  );

  // Compute reads every option (getters included: `count`, `overscan`, ...) so a change to any of them
  // re-applies; apply only hands the snapshot to the virtualizer.
  createEffect(
    () => ({ ...resolvedOptions }),
    (snapshot) => {
      applyOptions(snapshot);
    },
  );

  return virtualizer;
}
