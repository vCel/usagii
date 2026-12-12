import { afterEach, describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fireEvent, render, waitFor } from '@solidjs/testing-library';
import { DEFAULT_APPEARANCE_SETTINGS } from '@usagii/shared';
import { flush, onCleanup } from 'solid-js';
import { AppShell } from '../src/AppShell';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { createMemoryLayoutStorage } from '../src/lib/workspace-layout';
import {
  ActivityRail,
  BottomDrawerHost,
  CollapsibleCard,
  computeDetentMagneticDrag,
  DetentSlider,
  doesAnyPopoverOverlapRect,
  ErrorBoundaryCard,
  GlassPopover,
  InlineBlockHost,
  isModalOverlayActive,
  isPopoverOverlayActive,
  MAX_RIGHT_PANES,
  ModalHost,
  PaneLauncher,
  type RightPaneColumnState,
  RightSplitHost,
  registerPopoverOverlayElement,
  resetModalOverlayState,
  SecondaryDrawerHost,
  SmartScrollArea,
  WorkspaceShell,
} from '../src/primitives';
import {
  createBottomPaneRegistry,
  createDrawerRegistry,
  createInlineBlockRegistry,
  createModalRegistry,
  createRightPaneRegistry,
} from '../src/registries';

const PRIMITIVES_DIR = resolve(import.meta.dir, '../src/primitives');

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results;
}

afterEach(() => {
  resetModalOverlayState();
});

describe('Architecture & Layer Boundaries', () => {
  test('packages/ui/src/primitives/* has zero imports from features/*, pages/*, adapters/*, or domain schemas', () => {
    const files = collectTsFiles(PRIMITIVES_DIR);
    expect(files.length).toBeGreaterThan(10);

    const forbiddenImportRe = /(?:from|import)\s+['"][^'"]*(?:features|pages|adapters)\//;
    const forbiddenSharedRe = /(?:from|import)\s+['"]@usagii\/shared(?:\/[^'"]*)?['"]/;
    const forbiddenDomainSchemaRe = /\b(?:BrowserState|GitDiff|SubagentStep)\b/;
    for (const filePath of files) {
      const source = readFileSync(filePath, 'utf8');
      expect(forbiddenImportRe.test(source)).toBe(false);
      expect(forbiddenSharedRe.test(source)).toBe(false);
      expect(forbiddenDomainSchemaRe.test(source)).toBe(false);
    }
  });
});

describe('RightSplitHost & PaneTabBar invariants', () => {
  test('enforces MAX_RIGHT_PANES = 2, disables Split Right at cap, and auto-collapses empty panes', () => {
    expect(MAX_RIGHT_PANES).toBe(2);

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: (props) => <div data-view={`browser-${props.tabId}`}>Browser View</div>,
      },
      {
        kind: 'terminal',
        label: 'Terminal',
        allowMultiple: false,
        component: (props) => <div data-view={`terminal-${props.tabId}`}>Terminal View</div>,
      },
    ]);

    const [panes, setPanes] = createSignal<readonly RightPaneColumnState[]>([
      { id: 'pane-1', activeTabId: 't1', tabs: [{ id: 't1', kind: 'browser' }] },
      { id: 'pane-2', activeTabId: 't2', tabs: [{ id: 't2', kind: 'terminal' }] },
      { id: 'pane-3', activeTabId: 't3', tabs: [{ id: 't3', kind: 'browser' }] },
    ]);

    const spawned: Array<{ paneId: string; kind: string }> = [];

    const { container } = render(() => (
      <RightSplitHost
        panes={panes()}
        registry={registry}
        onSelectTab={(paneId, tabId) => {
          setPanes((prev) => prev.map((p) => (p.id === paneId ? { ...p, activeTabId: tabId } : p)));
        }}
        onCloseTab={(paneId, tabId) => {
          setPanes((prev) =>
            prev.map((p) =>
              p.id === paneId ? { ...p, tabs: p.tabs.filter((t) => t.id !== tabId) } : p,
            ),
          );
        }}
        onSpawnTab={(paneId, kind) => {
          spawned.push({ paneId, kind });
        }}
        onSplitRight={() => {}}
      />
    ));

    // Only 2 panes rendered despite 3 in state
    const renderedPanes = container.querySelectorAll('[data-right-pane-id]');
    expect(renderedPanes.length).toBe(2);
    expect(container.querySelector('[data-right-pane-id="pane-3"]')).toBeNull();

    // Opening Pane 1 More menu shows Split Right disabled at MAX_RIGHT_PANES = 2
    const moreBtn = container.querySelector<HTMLButtonElement>(
      '[data-right-pane-id="pane-1"] [data-pane-more-trigger="true"]',
    );
    expect(moreBtn).not.toBeNull();
    fireEvent.click(moreBtn as HTMLButtonElement);
    const splitBtnAtCap = container.querySelector<HTMLButtonElement>(
      '[data-split-right-trigger="true"]',
    );
    expect(splitBtnAtCap?.disabled).toBe(true);
    fireEvent.click(moreBtn as HTMLButtonElement);

    // Clicking '+' when 2+ entries are registered opens GlassPopover menu and tracks popover overlay
    const addBtn = container.querySelector<HTMLButtonElement>(
      '[data-right-pane-id="pane-1"] [data-pane-add-trigger="true"]',
    );
    expect(addBtn).not.toBeNull();
    expect(isPopoverOverlayActive()).toBe(false);
    fireEvent.click(addBtn as HTMLButtonElement);
    flush();
    flush();
    expect(isPopoverOverlayActive()).toBe(true);
    const menu = container.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();

    const menuItems = menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [];
    expect(menuItems.length).toBe(2);
    fireEvent.click(menuItems[0] as HTMLButtonElement);
    flush();
    expect(isPopoverOverlayActive()).toBe(false);
    expect(spawned).toEqual([{ paneId: 'pane-1', kind: 'browser' }]);

    // Closing the last tab of pane-2 collapses pane-2 and re-enables Split Right when 1 pane remains
    setPanes([
      { id: 'pane-1', activeTabId: 't1', tabs: [{ id: 't1', kind: 'browser' }] },
      { id: 'pane-2', activeTabId: null, tabs: [] },
    ]);
    flush();
    expect(container.querySelectorAll('[data-right-pane-id]').length).toBe(1);
    const remainingMoreBtn = container.querySelector<HTMLButtonElement>(
      '[data-right-pane-id="pane-1"] [data-pane-more-trigger="true"]',
    );
    fireEvent.click(remainingMoreBtn as HTMLButtonElement);
    const remainingSplitBtn = container.querySelector<HTMLButtonElement>(
      '[data-split-right-trigger="true"]',
    );
    expect(remainingSplitBtn?.disabled).toBe(false);

    // Closing the final pane's tab collapses the entire RightSplitHost
    setPanes([]);
    expect(container.querySelector('[data-right-split-host="true"]')).toBeNull();
  });

  test('closing the first of two panes keeps the second pane in its own slot without remounting it', () => {
    const mounts: string[] = [];
    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: (props) => {
          mounts.push(props.tabId);
          return <div data-view={`browser-${props.tabId}`}>Browser {props.tabId}</div>;
        },
      },
    ]);
    const [panes, setPanes] = createSignal<readonly RightPaneColumnState[]>([
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' }] },
      { id: 'pane-b', activeTabId: 'tb', tabs: [{ id: 'tb', kind: 'browser' }] },
    ]);
    const { container } = render(() => (
      <RightSplitHost
        panes={panes()}
        registry={registry}
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onSpawnTab={() => {}}
      />
    ));
    const paneB = container.querySelector('[data-right-pane-id="pane-b"]');
    const viewB = container.querySelector('[data-view="browser-tb"]');
    expect(paneB).not.toBeNull();
    expect(viewB).not.toBeNull();
    expect(mounts).toEqual(['ta', 'tb']);

    // Recreated pane objects (e.g. a resize) must not remount the slot either.
    setPanes((prev) => prev.map((p) => ({ ...p, flexGrow: 1.2 })));
    expect(container.querySelector('[data-right-pane-id="pane-b"]')).toBe(paneB);

    // Close the FIRST pane: pane-b keeps its original DOM node and view; pane-a's slot is the one removed.
    setPanes((prev) => prev.filter((p) => p.id !== 'pane-a'));
    const remaining = container.querySelectorAll('[data-right-pane-id]');
    expect(remaining.length).toBe(1);
    expect(remaining[0]).toBe(paneB as Element);
    expect(container.querySelector('[data-view="browser-tb"]')).toBe(viewB);
    expect(container.querySelector('[data-view="browser-ta"]')).toBeNull();
    expect(mounts).toEqual(['ta', 'tb']);
  });

  test('a fused pane keeps its column sizing class when it moves from second to first position', () => {
    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: (props) => <div data-view={`browser-${props.tabId}`}>Browser</div>,
      },
    ]);
    const [panes, setPanes] = createSignal<readonly RightPaneColumnState[]>([
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' }] },
      { id: 'pane-b', activeTabId: 'tb', tabs: [{ id: 'tb', kind: 'browser' }] },
    ]);
    const { container } = render(() => (
      <RightSplitHost
        panes={panes()}
        registry={registry}
        paneClass="rounded-panel"
        fused
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onSpawnTab={() => {}}
      />
    ));
    const paneB = container.querySelector<HTMLElement>('[data-right-pane-id="pane-b"]');
    expect(paneB?.classList.contains('ura-right-pane-col')).toBe(true);
    expect(paneB?.classList.contains('ura-divider-l')).toBe(true);

    // pane-b becomes the first column: its seam edge goes away, but its flex sizing class must survive.
    setPanes((prev) => prev.filter((p) => p.id !== 'pane-a'));
    const survivor = container.querySelector<HTMLElement>('[data-right-pane-id="pane-b"]');
    expect(survivor).toBe(paneB);
    expect(survivor?.classList.contains('ura-right-pane-col')).toBe(true);
    expect(survivor?.classList.contains('ura-divider-l')).toBe(false);
  });

  test('PaneTabBar spawns directly on + when only 1 registry entry exists', () => {
    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);

    const spawned: string[] = [];
    const { container } = render(() => (
      <RightSplitHost
        panes={[{ id: 'p1', activeTabId: 't1', tabs: [{ id: 't1', kind: 'browser' }] }]}
        registry={registry}
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onSpawnTab={(_paneId, kind) => spawned.push(kind)}
      />
    ));

    const addBtn = container.querySelector<HTMLButtonElement>('[data-pane-add-trigger="true"]');
    fireEvent.click(addBtn as HTMLButtonElement);
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(spawned).toEqual(['browser']);
  });
});

describe('BottomDrawerHost', () => {
  test('renders docked tabs from BottomPaneRegistry and auto-collapses when empty', () => {
    const registry = createBottomPaneRegistry([
      {
        kind: 'terminal',
        label: 'Terminal',
        allowMultiple: true,
        component: (props) => <div data-terminal-tab={props.tabId}>Terminal Output</div>,
      },
    ]);

    const [open, setOpen] = createSignal(true);
    const [tabs, setTabs] = createSignal([{ id: 'term-1', kind: 'terminal' as const }]);

    const { container } = render(() => (
      <BottomDrawerHost
        open={open()}
        tabs={tabs()}
        activeTabId="term-1"
        registry={registry}
        onSelectTab={() => {}}
        onCloseTab={(tabId) => setTabs((prev) => prev.filter((t) => t.id !== tabId))}
        onSpawnTab={() => {}}
      />
    ));

    expect(container.querySelector('[data-bottom-drawer-host="true"]')).not.toBeNull();
    expect(container.querySelector('[data-terminal-tab="term-1"]')?.textContent).toBe(
      'Terminal Output',
    );

    setTabs([]);
    expect(container.querySelector('[data-bottom-drawer-host="true"]')).toBeNull();

    setTabs([{ id: 'term-2', kind: 'terminal' }]);
    setOpen(false);
    expect(container.querySelector('[data-bottom-drawer-host="true"]')).toBeNull();
  });
});

describe('ModalHost & ModalShell WebView2 coordination', () => {
  test('tracks stacked modals via setModalOverlayActive and invokes onModalOverlayActiveChange', () => {
    const registry = createModalRegistry([
      {
        id: 'settings-hub',
        title: 'Settings Hub',
        size: 'lg',
        dismissible: true,
        component: () => <div data-modal-content="settings">Settings Body</div>,
      },
      {
        id: 'confirm-gate',
        title: 'Confirm Action',
        size: 'sm',
        dismissible: false,
        component: () => <div data-modal-content="confirm">Confirm Body</div>,
      },
    ]);

    const overlaySignals: boolean[] = [];
    const modalOne = { instanceId: 'm1', modalId: 'settings-hub' as const };
    const modalTwo = { instanceId: 'm2', modalId: 'confirm-gate' as const };
    const [stack, setStack] = createSignal<readonly (typeof modalOne | typeof modalTwo)[]>([]);

    render(() => (
      <ModalHost
        stack={stack()}
        registry={registry}
        onClose={(instanceId) =>
          setStack((prev) => prev.filter((m) => m.instanceId !== instanceId))
        }
        onModalOverlayActiveChange={(active) => overlaySignals.push(active)}
      />
    ));

    expect(isModalOverlayActive()).toBe(false);

    // Open first modal -> active becomes true
    setStack([modalOne]);
    expect(isModalOverlayActive()).toBe(true);
    expect(document.body.querySelector('[data-modal-content="settings"]')).not.toBeNull();

    // Stack second modal -> active stays true
    setStack([modalOne, modalTwo]);
    expect(isModalOverlayActive()).toBe(true);

    // Pop first modal -> still true while modalTwo remains
    setStack([modalTwo]);
    expect(isModalOverlayActive()).toBe(true);

    // Close final modal -> resets to false
    setStack([]);
    expect(isModalOverlayActive()).toBe(false);
    expect(overlaySignals).toEqual([true, false]);
  });
});

describe('WorkspaceShell, ActivityRail, SecondaryDrawerHost, InlineBlockHost & Controls', () => {
  test('ActivityRail + SecondaryDrawerHost switch panels from DrawerRegistry inside WorkspaceShell', () => {
    const drawerReg = createDrawerRegistry([
      {
        id: 'agents',
        label: 'Agents',
        icon: () => <span>A</span>,
        order: 1,
        component: () => <div data-drawer-body="agents">Agents Drawer</div>,
      },
      {
        id: 'workflows',
        label: 'Workflows',
        icon: () => <span>W</span>,
        order: 2,
        component: () => <div data-drawer-body="workflows">Workflows Drawer</div>,
      },
    ]);

    const [open, setOpen] = createSignal(true);
    const [activeId, setActiveId] = createSignal<string>('agents');

    const { container } = render(() => (
      <WorkspaceShell
        rail={
          <ActivityRail
            registry={drawerReg}
            activeDrawerId={activeId()}
            drawerOpen={open()}
            onSelectDrawer={(id) => {
              if (id === 'agents' || id === 'workflows') {
                setActiveId(id);
                setOpen(true);
              }
            }}
          />
        }
        drawer={
          <SecondaryDrawerHost
            open={open()}
            activeDrawerId={activeId()}
            registry={drawerReg}
            onClose={() => setOpen(false)}
          />
        }
        main={<div data-main-chat="true">Chat Column</div>}
      />
    ));

    expect(container.querySelector('[data-workspace-shell="true"]')).not.toBeNull();
    expect(container.querySelector('[data-drawer-body="agents"]')?.textContent).toBe(
      'Agents Drawer',
    );

    const workflowsBtn = container.querySelector<HTMLButtonElement>('[data-rail-item="workflows"]');
    fireEvent.click(workflowsBtn as HTMLButtonElement);
    expect(container.querySelector('[data-drawer-body="workflows"]')?.textContent).toBe(
      'Workflows Drawer',
    );
  });

  test('InlineBlockHost + CollapsibleCard + ErrorBoundaryCard isolate throwing block renderers', () => {
    const inlineReg = createInlineBlockRegistry([
      {
        kind: 'reasoning-pill',
        label: 'Reasoning',
        component: (props) => (
          <CollapsibleCard title="Reasoning" defaultOpen={false}>
            <div>{String(props.payload)}</div>
          </CollapsibleCard>
        ),
      },
      {
        kind: 'broken-plugin',
        label: 'Broken Plugin',
        component: () => {
          throw new Error('Plugin exploded');
        },
      },
    ]);

    const { container } = render(() => (
      <div>
        <InlineBlockHost
          id="blk-1"
          kind="reasoning-pill"
          payload="Checked types"
          registry={inlineReg}
        />
        <InlineBlockHost id="blk-2" kind="broken-plugin" payload={{}} registry={inlineReg} />
      </div>
    ));

    const card = container.querySelector('[data-collapsible-card="true"]');
    expect(card?.getAttribute('data-open')).toBe('false');
    const toggleBtn = card?.querySelector<HTMLButtonElement>('button[aria-expanded]');
    fireEvent.click(toggleBtn as HTMLButtonElement);
    expect(card?.getAttribute('data-open')).toBe('true');

    const errCard = container.querySelector('[data-error-boundary-card="true"]');
    expect(errCard?.textContent).toContain('Plugin exploded');
  });

  test('DetentSlider keyboard navigation and SmartScrollArea hover/edge attributes work', () => {
    const [val, setVal] = createSignal(1);
    const { container } = render(() => (
      <div>
        <DetentSlider
          ariaLabel="Effort"
          options={[
            { id: 'low', label: 'Low', tickLabel: 'low' },
            { id: 'med', label: 'Medium', tickLabel: 'med' },
            { id: 'high', label: 'High', tickLabel: 'high' },
          ]}
          value={val()}
          onChange={setVal}
        />
        <SmartScrollArea ariaLabel="Messages">
          <div>Row 1</div>
        </SmartScrollArea>
      </div>
    ));

    const slider = container.querySelector<HTMLElement>('[role="slider"]');
    expect(slider?.getAttribute('aria-valuenow')).toBe('1');
    fireEvent.keyDown(slider as HTMLElement, { key: 'ArrowRight' });
    expect(val()).toBe(2);
    fireEvent.keyDown(slider as HTMLElement, { key: 'Home' });
    expect(val()).toBe(0);
    fireEvent.keyDown(slider as HTMLElement, { key: 'End' });
    expect(val()).toBe(2);

    const drag = computeDetentMagneticDrag(0, 0.45, 3);
    expect(drag.index).toBe(1);
    expect(drag.snapped).toBe(true);

    const scrollFrame = container.querySelector('.smart-scroll');
    expect(scrollFrame?.getAttribute('data-hovered')).toBe('false');
    expect(scrollFrame?.getAttribute('data-at-edge')).toBe('true');
    fireEvent.pointerEnter(scrollFrame as Element);
    expect(scrollFrame?.getAttribute('data-hovered')).toBe('true');
  });

  test('ErrorBoundaryCard renders fallback directly for failing children', () => {
    const Boom = () => {
      throw new Error('Boom!');
    };
    const { container } = render(() => (
      <ErrorBoundaryCard title="Custom Crash" retryLabel="Reload">
        <Boom />
      </ErrorBoundaryCard>
    ));

    const alert = container.querySelector('[data-error-boundary-card="true"]');
    expect(alert?.textContent).toContain('Custom Crash');
    expect(alert?.textContent).toContain('Boom!');
    expect(alert?.textContent).toContain('Reload');
  });

  test('AppShell wires WorkspaceShell, ActivityRail, SecondaryDrawerHost, RightSplitHost (2-pane cap), BottomDrawerHost (inside main chat), and ModalHost', async () => {
    const appearance = { settings: DEFAULT_APPEARANCE_SETTINGS, themes: [] };
    const { container, getByRole } = render(() => (
      <AppShell
        ipc={{
          attach: async () => ({
            pid: 1,
            engineVersion: '0.1.0',
            reattached: false,
            pipeName: 'test',
          }),
          getAppearance: async () => appearance,
          updateSettings: async (settings) => ({ ...appearance, settings }),
          scanThemes: async () => [],
          importTheme: async () => {
            throw new Error('unused');
          },
        }}
        layoutStorage={createMemoryLayoutStorage()}
        restoreSidePaneOnLaunch
        mediaPort={{
          matchMedia: (media) => ({
            media,
            matches: false,
            addEventListener: () => {},
            removeEventListener: () => {},
          }),
        }}
        pickFile={async () => null}
        themeRoot={document.createElement('div')}
        locale="en"
      />
    ));

    expect(container.querySelector('[data-workspace-shell="true"]')).not.toBeNull();
    expect(container.querySelector('[data-activity-rail="true"]')).not.toBeNull();
    expect(container.querySelector('[data-secondary-drawer-host="true"]')).not.toBeNull();

    // Terminal bottom drawer is docked inside the Main Chat column, never under RightSplitHost.
    // Toggle terminal lives in the top bar (not the left rail) and the right-pane Preview button was removed.
    const topBar = container.querySelector('header[data-shell-topbar="true"]');
    expect(topBar?.querySelector('button[aria-label="Toggle terminal"]')).not.toBeNull();
    expect(topBar?.querySelector('button[aria-label="Preview"]')).toBeNull();
    expect(
      container
        .querySelector('[data-activity-rail="true"]')
        ?.querySelector('button[aria-label="Toggle terminal"]'),
    ).toBeNull();
    fireEvent.click(getByRole('button', { name: 'Toggle terminal' }));
    const chatPane = container.querySelector('[data-chat-pane="true"]');
    expect(chatPane?.querySelector('[data-bottom-drawer-host="true"]')).not.toBeNull();

    // Open side pane -> launcher offers Browser tab, Terminal, Side Chat, Git; spawn Browser tab -> unified single header row
    fireEvent.click(getByRole('button', { name: 'Toggle side panes' }));
    fireEvent.click(getByRole('button', { name: /^Browser tab\b/ }));
    const rightHost = container.querySelector('[data-right-split-host="true"]');
    expect(rightHost?.getAttribute('data-pane-count')).toBe('1');
    expect(rightHost?.querySelector('[data-bottom-drawer-host="true"]')).toBeNull();
    expect(rightHost?.querySelector('[data-tauri-drag-region]')).toBeNull();
    expect(
      container
        .querySelector('[data-activity-rail="true"]')
        ?.hasAttribute('data-tauri-drag-region'),
    ).toBe(false);
    expect(
      container
        .querySelector('[data-workspace-shell="true"]')
        ?.hasAttribute('data-tauri-drag-region'),
    ).toBe(false);
    expect(rightHost?.querySelectorAll('[aria-label="New tab"]').length).toBe(1);

    // Side Chat & Terminal are in the '+' new tab dropdown, not the top bar
    expect(
      container.querySelector(
        'header[data-shell-topbar="true"] button[aria-label="Toggle side chat"]',
      ),
    ).toBeNull();
    const primaryAddBtn = rightHost?.querySelector<HTMLButtonElement>(
      '[data-right-pane-id="primary"] [data-pane-add-trigger="true"]',
    );
    fireEvent.click(primaryAddBtn as HTMLButtonElement);
    expect(container.textContent).toContain('Side Chat');
    expect(container.textContent).toContain('Terminal');
    expect(container.textContent).toContain('Browser tab');
    // Spawn side-pane Terminal: mounts single-session terminal without vertical tab list
    fireEvent.click(getByRole('menuitem', { name: 'Terminal' }));
    // The terminal view is a lazy import: wait for it instead of reading it synchronously after the click.
    await waitFor(
      () => {
        expect(rightHost?.querySelector('[data-terminal-view="true"]')).not.toBeNull();
      },
      { timeout: 5000 },
    );
    const sideTerm = rightHost?.querySelector('[data-terminal-view="true"]');
    expect(sideTerm?.querySelector('[data-pane-aside="true"]')).toBeNull();
    // Switch back to Browser tab so the remaining assertions operate on Preview
    const browserTabChip = rightHost?.querySelector<HTMLButtonElement>('[role="tab"]');
    if (browserTabChip) fireEvent.click(browserTabChip);

    // Toggle side panes collapses/minimizes side panes while keeping Context panels (Inspector) visible
    const toggleSidePanesBtn = getByRole('button', { name: 'Toggle side panes' });
    expect(toggleSidePanesBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggleSidePanesBtn);
    expect(container.querySelector('[data-right-split-host="true"]')).toBeNull();
    expect(container.querySelector('[aria-label="Inspector"]')).not.toBeNull();
    expect(toggleSidePanesBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggleSidePanesBtn);
    expect(
      container.querySelector('[data-right-split-host="true"]')?.getAttribute('data-pane-count'),
    ).toBe('1');
    expect(container.querySelector('[aria-label="Inspector"]')).toBeNull();

    // More menu holds Split Right and Close Pane (caps at MAX_RIGHT_PANES = 2)
    const primaryMoreBtn = container.querySelector<HTMLButtonElement>(
      '[data-right-pane-id="primary"] [data-pane-more-trigger="true"]',
    );
    fireEvent.click(primaryMoreBtn as HTMLButtonElement);
    const splitRightBtn = container.querySelector<HTMLButtonElement>(
      '[data-split-right-trigger="true"]',
    );
    expect(splitRightBtn?.disabled).toBe(false);
    fireEvent.click(splitRightBtn as HTMLButtonElement);
    expect(
      container.querySelector('[data-right-split-host="true"]')?.getAttribute('data-pane-count'),
    ).toBe('2');
    expect(container.querySelector('[data-right-pane-id="secondary"]')?.textContent).toContain(
      'Open in this pane',
    );

    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        '[data-right-pane-id="primary"] [data-pane-more-trigger="true"]',
      ) as HTMLButtonElement,
    );
    const disabledSplitRight = container.querySelector<HTMLButtonElement>(
      '[data-split-right-trigger="true"]',
    );
    expect(disabledSplitRight?.disabled).toBe(true);

    // Unified topBar keeps window controls above right split panes (no overlap)
    expect(topBar?.querySelector('button[aria-label="Close window"]')).not.toBeNull();
    expect(
      container.querySelector('[data-right-split-host="true"] button[aria-label="Close window"]'),
    ).toBeNull();

    // Closing pane 1 via More -> Close Pane removes pane 1's own slot: pane 2 keeps its id and DOM node and becomes
    // the first column (no content swap into pane 1's slot), and Inspector stays hidden.
    const survivorBeforeClose = container.querySelector('[data-right-pane-id="secondary"]');
    expect(survivorBeforeClose).not.toBeNull();
    const primaryClosePaneBtn = container.querySelector<HTMLButtonElement>(
      '[data-close-pane-trigger="true"]',
    );
    expect(primaryClosePaneBtn?.textContent).toContain('Close Pane');
    fireEvent.click(primaryClosePaneBtn as HTMLButtonElement);
    expect(
      container.querySelector('[data-right-split-host="true"]')?.getAttribute('data-pane-count'),
    ).toBe('1');
    expect(container.querySelector('[data-right-pane-id="primary"]')).toBeNull();
    expect(container.querySelector('[data-right-pane-id="secondary"]')).toBe(
      survivorBeforeClose as Element,
    );
    expect(container.querySelector('[aria-label="Inspector"]')).toBeNull();

    // Promoted pane closes via tab Close button and restores Inspector
    const promotedPane = container.querySelector('[data-right-pane-id="secondary"]');
    const closeButtons = promotedPane?.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Close"], button[aria-label^="Close "]',
    );
    expect(closeButtons?.length).toBeGreaterThanOrEqual(1);
    for (const btn of Array.from(closeButtons ?? [])) {
      fireEvent.click(btn);
    }
    expect(container.querySelector('[data-right-split-host="true"]')).toBeNull();
    expect(container.querySelector('[aria-label="Inspector"]')).not.toBeNull();

    // External close via Toggle side panes when 2 right panes are open hides both panes and restores Inspector
    fireEvent.click(getByRole('button', { name: 'Toggle side panes' }));
    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        '[data-right-pane-id="primary"] [data-pane-more-trigger="true"]',
      ) as HTMLButtonElement,
    );
    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        '[data-split-right-trigger="true"]',
      ) as HTMLButtonElement,
    );
    expect(
      container.querySelector('[data-right-split-host="true"]')?.getAttribute('data-pane-count'),
    ).toBe('2');
    fireEvent.click(getByRole('button', { name: 'Toggle side panes' }));
    expect(container.querySelector('[data-right-split-host="true"]')).toBeNull();
    expect(container.querySelector('[aria-label="Inspector"]')).not.toBeNull();

    // Settings ModalHost coordinates isModalOverlayActive()
    expect(isModalOverlayActive()).toBe(false);
    fireEvent.click(getByRole('button', { name: 'Settings' }));
    expect(isModalOverlayActive()).toBe(true);
    fireEvent.click(getByRole('button', { name: 'Settings' }));
    expect(isModalOverlayActive()).toBe(false);
  });

  test('RightSplitHost normalizes pane flex-grow so a single pane fills 100% width with no gap', () => {
    const registry = createRightPaneRegistry([
      {
        kind: 'git',
        label: 'Git',
        allowMultiple: false,
        component: () => <div>Git</div>,
      },
      {
        kind: 'parallel',
        label: 'Parallel',
        allowMultiple: false,
        component: () => <div>Parallel</div>,
      },
    ]);

    const [panes, setPanes] = createSignal<readonly RightPaneColumnState[]>([
      { id: 'primary', activeTabId: 't1', tabs: [{ id: 't1', kind: 'git' }], flexGrow: 0.5 },
    ]);

    const { container } = render(() => (
      <RightSplitHost
        panes={panes()}
        registry={registry}
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onSpawnTab={() => {}}
      />
    ));

    const singlePaneEl = container.querySelector<HTMLElement>('[data-right-pane-id="primary"]');
    expect(singlePaneEl?.style.getPropertyValue('--ura-pane-flex')).toBe('1');

    setPanes([
      { id: 'primary', activeTabId: 't1', tabs: [{ id: 't1', kind: 'git' }], flexGrow: 0.25 },
      {
        id: 'secondary',
        activeTabId: 't2',
        tabs: [{ id: 't2', kind: 'parallel' }],
        flexGrow: 0.75,
      },
    ]);

    const p1 = container.querySelector<HTMLElement>('[data-right-pane-id="primary"]');
    const p2 = container.querySelector<HTMLElement>('[data-right-pane-id="secondary"]');
    const f1 = Number(p1?.style.getPropertyValue('--ura-pane-flex'));
    const f2 = Number(p2?.style.getPropertyValue('--ura-pane-flex'));
    expect(f1 + f2).toBeCloseTo(2, 5);
    expect(f1).toBeCloseTo(0.5, 5);
    expect(f2).toBeCloseTo(1.5, 5);
  });

  test('doesAnyPopoverOverlapRect checks spatial intersection against registered popovers', () => {
    resetModalOverlayState();
    const el = document.createElement('div');
    document.body.appendChild(el);
    let left = 20;
    let top = 40;
    el.getBoundingClientRect = () =>
      ({
        left,
        top,
        right: left + 160,
        bottom: top + 120,
        width: 160,
        height: 120,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
    const unregister = registerPopoverOverlayElement(el);
    const previewRect = {
      left: 600,
      top: 100,
      right: 1100,
      bottom: 700,
      width: 500,
      height: 600,
      x: 600,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect;
    expect(doesAnyPopoverOverlapRect(previewRect)).toBe(false);
    left = 650;
    top = 120;
    expect(doesAnyPopoverOverlapRect(previewRect)).toBe(true);
    unregister();
    el.remove();
    expect(doesAnyPopoverOverlapRect(previewRect)).toBe(false);
  });

  test('spawning Side Chat on an empty browser pane replaces the Browser tab cleanly', () => {
    const layoutStorage = createMemoryLayoutStorage({
      version: 1,
      splitOpen: true,
      splitTab: 'preview',
    });
    const appearance = { settings: DEFAULT_APPEARANCE_SETTINGS, themes: [] };
    const { container, getByText } = render(() => (
      <AppShell
        showDiagnostics={false}
        layoutStorage={layoutStorage}
        restoreSidePaneOnLaunch
        ipc={{
          attach: async () => ({
            engineVersion: 'test',
            protocolVersion: 1,
            pid: 1,
            pipeName: 'test',
          }),
          getAppearance: async () => appearance,
          updateSettings: async (settings) => ({ ...appearance, settings }),
          scanThemes: async () => [],
          importTheme: async () => {
            throw new Error('unused');
          },
        }}
        mediaPort={{
          matchMedia: (media) => ({
            media,
            matches: false,
            addEventListener: () => {},
            removeEventListener: () => {},
          }),
        }}
        pickFile={async () => null}
        themeRoot={document.createElement('div')}
        locale="en"
      />
    ));
    const addBtn = container.querySelector<HTMLButtonElement>(
      '[data-right-pane-id="primary"] [data-pane-add-trigger="true"]',
    );
    expect(addBtn).not.toBeNull();
    // A pane without a browser page title or hostname shows the localized Browser fallback.
    const initialTabs = container.querySelectorAll('[data-right-pane-id="primary"] [role="tab"]');
    expect(initialTabs.length).toBe(1);
    expect(initialTabs[0]?.textContent).toContain('Browser');

    fireEvent.click(addBtn as HTMLButtonElement);
    fireEvent.click(getByText('Side Chat'));
    const tabs = container.querySelectorAll('[data-right-pane-id="primary"] [role="tab"]');
    expect(tabs.length).toBe(1);
    expect(tabs[0]?.textContent).toContain('Side Chat');
    expect(tabs[0]?.textContent).not.toContain('Browser');
  });

  test('Split bottom creates fused vertical split panes in RightSplitHost and renders PaneLauncher rows', () => {
    const layoutStorage = createMemoryLayoutStorage({
      version: 1,
      splitOpen: true,
      splitTab: 'preview',
    });
    const appearance = { settings: DEFAULT_APPEARANCE_SETTINGS, themes: [] };
    const { container } = render(() => (
      <AppShell
        showDiagnostics={false}
        layoutStorage={layoutStorage}
        restoreSidePaneOnLaunch
        ipc={{
          attach: async () => ({
            engineVersion: 'test',
            protocolVersion: 1,
            pid: 1,
            pipeName: 'test',
          }),
          getAppearance: async () => appearance,
          updateSettings: async (settings) => ({ ...appearance, settings }),
          scanThemes: async () => [],
          importTheme: async () => {
            throw new Error('unused');
          },
        }}
        mediaPort={{
          matchMedia: (media) => ({
            media,
            matches: false,
            addEventListener: () => {},
            removeEventListener: () => {},
          }),
        }}
        pickFile={async () => null}
        themeRoot={document.createElement('div')}
        locale="en"
      />
    ));

    const moreBtn = container.querySelector<HTMLButtonElement>(
      '[data-right-pane-id="primary"] [data-pane-more-trigger="true"]',
    );
    fireEvent.click(moreBtn as HTMLButtonElement);
    const splitBottomBtn = container.querySelector<HTMLButtonElement>(
      '[data-split-bottom-trigger="true"]',
    );
    expect(splitBottomBtn?.disabled).toBe(false);
    fireEvent.click(splitBottomBtn as HTMLButtonElement);

    const group = container.querySelector<HTMLElement>('[data-right-pane-group="true"]');
    expect(group?.getAttribute('data-split-direction')).toBe('vertical');
    const secondary = container.querySelector<HTMLElement>('[data-right-pane-id="secondary"]');
    expect(secondary?.querySelector('[data-pane-launcher="true"]')).not.toBeNull();
    expect(secondary?.textContent).toContain('Browser tab');
    expect(secondary?.textContent).toContain('Git');

    // Both Split right and Split bottom are disabled at MAX_RIGHT_PANES = 2
    fireEvent.click(moreBtn as HTMLButtonElement);
    expect(
      container.querySelector<HTMLButtonElement>('[data-split-right-trigger="true"]')?.disabled,
    ).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>('[data-split-bottom-trigger="true"]')?.disabled,
    ).toBe(true);
  });

  test('PaneLauncher renders list rows and triggers item selection', () => {
    const picked: string[] = [];
    const { getByRole, getByText } = render(() => (
      <PaneLauncher
        title="Choose a view"
        subtitle="Pick one view"
        items={[
          {
            id: 'git',
            label: 'Git',
            description: 'Diffs and branches',
            onSelect: () => picked.push('git'),
          },
          {
            id: 'chat',
            label: 'Side Chat',
            description: 'Ask in context',
            onSelect: () => picked.push('chat'),
          },
        ]}
      />
    ));
    expect(getByText('Choose a view')).toBeTruthy();
    expect(getByText('Diffs and branches')).toBeTruthy();
    fireEvent.click(getByRole('button', { name: /Git/ }));
    expect(picked).toEqual(['git']);
  });

  test('updating a pane tab title does not unmount or remount the active preview component', () => {
    let mountCount = 0;
    let unmountCount = 0;
    const registry = createRightPaneRegistry([
      {
        kind: 'preview',
        label: 'Preview',
        allowMultiple: true,
        component: () => {
          mountCount += 1;
          onCleanup(() => {
            unmountCount += 1;
          });
          return <div data-test-preview-instance="true">preview body</div>;
        },
      },
    ]);
    const [tabTitle, setTabTitle] = createSignal('Initial Title');
    const panes = () => [
      {
        id: 'primary',
        activeTabId: 'primary-root',
        tabs: [
          {
            id: 'primary-root',
            kind: 'preview' as const,
            title: tabTitle(),
            closable: true,
          },
        ],
      },
    ];
    const { container } = render(() => (
      <RightSplitHost
        panes={panes()}
        registry={registry}
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onSpawnTab={() => {}}
      />
    ));
    const initialEl = container.querySelector('[data-test-preview-instance="true"]');
    expect(mountCount).toBe(1);
    setTabTitle('Navigated Page Title');
    setTabTitle('Second Navigation Title');
    expect(mountCount).toBe(1);
    expect(unmountCount).toBe(0);
    expect(container.querySelector('[data-test-preview-instance="true"]')).toBe(initialEl);
  });

  test('non-overlapping GlassPopover never falsely triggers doesAnyPopoverOverlapRect', () => {
    resetModalOverlayState();
    const [open, setOpen] = createSignal(false);
    const previewRect = {
      left: 600,
      top: 100,
      right: 1100,
      bottom: 700,
      width: 500,
      height: 600,
      x: 600,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect;

    const { container } = render(() => (
      <div>
        <GlassPopover open={open()} onClose={() => setOpen(false)} ariaLabel="Left dropdown">
          <span>item</span>
        </GlassPopover>
      </div>
    ));

    setOpen(true);
    const surface = container.querySelector<HTMLElement>('[data-popover-surface="true"]');
    expect(surface).not.toBeNull();
    if (surface) {
      surface.getBoundingClientRect = () =>
        ({
          left: 20,
          top: 40,
          right: 220,
          bottom: 200,
          width: 200,
          height: 160,
          x: 20,
          y: 40,
          toJSON: () => ({}),
        }) as DOMRect;
    }
    expect(doesAnyPopoverOverlapRect(previewRect)).toBe(false);
    setOpen(false);
    expect(isPopoverOverlayActive()).toBe(false);
  });
});
