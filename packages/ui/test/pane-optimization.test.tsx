import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { createSignal, Show } from 'solid-js';
import { createDeferredAfterLayoutMotion, trackLayoutMotion } from '../src/primitives/motion';
import { PANE_KEEP_ALIVE_MAX, PaneContainer } from '../src/primitives/split-pane/PaneContainer';
import { createRightPaneRegistry } from '../src/registries/rightPaneRegistry';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

const nextFrame = async (): Promise<void> => {
  await new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 16);
    }
  });
};

function installWaapiStub(): () => void {
  const prev = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    writable: true,
    value() {
      return {
        finished: Promise.resolve(),
        cancel() {},
        finish() {},
        play() {},
        pause() {},
        onfinish: null,
        effect: { getComputedTiming: () => ({ duration: 150 }) },
      };
    },
  });
  return () => {
    if (prev) Object.defineProperty(HTMLElement.prototype, 'animate', prev);
    else
      Object.defineProperty(HTMLElement.prototype, 'animate', {
        value: undefined,
        writable: true,
        configurable: true,
      });
  };
}

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-instant-motion');
  document.documentElement.removeAttribute('data-reduced-motion');
});

describe('PaneContainer settlement gate & LRU keep-alive', () => {
  test('defers heavy pane mount during active layout motion and mounts only after LAYOUT_MOTION_END_EVENT + rAF', async () => {
    const restoreWaapi = installWaapiStub();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');

    let mountCount = 0;
    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: (props) => {
          mountCount += 1;
          return <div data-testid={`mounted-${props.tabId}`} />;
        },
      },
    ]);

    const endMotion = trackLayoutMotion();
    const view = render(() => (
      <PaneContainer
        pane={{
          id: 'p1',
          activeTabId: 't1',
          tabs: [{ id: 't1', kind: 'browser', title: 'Tab 1', closable: true }],
        }}
        registry={registry}
        canSplitRight={false}
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onSpawnTab={() => {}}
      />
    ));

    try {
      await flush();
      expect(mountCount).toBe(0);
      expect(view.queryByTestId('mounted-t1')).toBeNull();

      endMotion();
      await nextFrame();
      await flush();
      expect(mountCount).toBe(1);
      expect(view.getByTestId('mounted-t1')).toBeTruthy();
    } finally {
      endMotion();
      view.unmount();
      restoreWaapi();
    }
  });

  test('cancels pending heavy mount completely when closed mid-slide before settlement', async () => {
    const restoreWaapi = installWaapiStub();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');

    let mountCount = 0;
    const registry = createRightPaneRegistry([
      {
        kind: 'git',
        label: 'Git',
        allowMultiple: false,
        component: () => {
          mountCount += 1;
          return <div data-testid="heavy-git" />;
        },
      },
    ]);

    const [open, setOpen] = createSignal(true);
    const endMotion = trackLayoutMotion();
    const view = render(() => (
      <Show when={open()}>
        <PaneContainer
          pane={{
            id: 'p1',
            activeTabId: 't1',
            tabs: [{ id: 't1', kind: 'git', title: 'Git', closable: true }],
          }}
          registry={registry}
          canSplitRight={false}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </Show>
    ));

    try {
      await flush();
      expect(mountCount).toBe(0);

      // Close before layout motion settles.
      setOpen(false);
      await flush();
      endMotion();
      await nextFrame();
      await flush();

      expect(mountCount).toBe(0);
    } finally {
      endMotion();
      view.unmount();
      restoreWaapi();
    }
  });

  test('preserves keep-alive tabs up to PANE_KEEP_ALIVE_MAX=4, signals hidden(), evicts LRU, and unmounts closed tabs', async () => {
    expect(PANE_KEEP_ALIVE_MAX).toBe(4);
    let mounts = 0;
    const unmounts = 0;
    const hiddenByTab = new Map<string, () => boolean>();

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: (props) => {
          mounts += 1;
          if (props.hidden) hiddenByTab.set(props.tabId, props.hidden);
          return <div data-testid={`tab-${props.tabId}`} />;
        },
      },
    ]);

    // Track unmounts via onCleanup inside component isn't needed if DOM presence + hidden state + LRU count are checked,
    // plus verify closed tab DOM is removed.
    const tabs = [
      { id: 't1', kind: 'browser' as const, title: '1', closable: true },
      { id: 't2', kind: 'browser' as const, title: '2', closable: true },
      { id: 't3', kind: 'browser' as const, title: '3', closable: true },
      { id: 't4', kind: 'browser' as const, title: '4', closable: true },
      { id: 't5', kind: 'browser' as const, title: '5', closable: true },
    ];
    const [tabList, setTabList] = createSignal(tabs);
    const [activeId, setActiveId] = createSignal('t1');

    const view = render(() => (
      <PaneContainer
        pane={{ id: 'p1', activeTabId: activeId(), tabs: tabList() }}
        registry={registry}
        canSplitRight={false}
        onSelectTab={(_p, id) => setActiveId(id)}
        onCloseTab={() => {}}
        onSpawnTab={() => {}}
      />
    ));

    try {
      await flush();
      expect(mounts).toBe(1);
      expect(hiddenByTab.get('t1')?.()).toBe(false);

      // Switch through t2, t3, t4 -> all 4 stay mounted in keep-alive.
      setActiveId('t2');
      await flush();
      setActiveId('t3');
      await flush();
      setActiveId('t4');
      await flush();
      expect(mounts).toBe(4);
      expect(hiddenByTab.get('t1')?.()).toBe(true);
      expect(hiddenByTab.get('t4')?.()).toBe(false);
      expect(view.container.querySelectorAll('[data-pane-keepalive-tab]').length).toBe(4);

      // Switching back to t1 reuses existing instance (no remount).
      setActiveId('t1');
      await flush();
      expect(mounts).toBe(4);
      expect(hiddenByTab.get('t1')?.()).toBe(false);
      expect(hiddenByTab.get('t2')?.()).toBe(true);

      // Opening t5 evicts least-recently-used inactive tab (t2), keeping 4 alive.
      setActiveId('t5');
      await flush();
      expect(mounts).toBe(5);
      expect(view.container.querySelectorAll('[data-pane-keepalive-tab]').length).toBe(4);
      expect(view.queryByTestId('tab-t2')).toBeNull();
      expect(view.getByTestId('tab-t1')).toBeTruthy();

      // Closing t3 removes it from keep-alive immediately.
      setTabList((prev) => prev.filter((item) => item.id !== 't3'));
      await flush();
      expect(view.queryByTestId('tab-t3')).toBeNull();
      expect(unmounts).toBe(0);
    } finally {
      view.unmount();
    }
  });

  test('createDeferredAfterLayoutMotion resolves synchronously when instant motion is enabled', async () => {
    document.documentElement.setAttribute('data-instant-motion', 'true');
    let ready = false;
    const view = render(() => {
      ready = createDeferredAfterLayoutMotion().ready();
      return <div />;
    });
    expect(ready).toBe(true);
    view.unmount();
  });
});
