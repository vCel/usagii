import { createSignal } from 'solid-js';
import { Tabs } from '../../../components/primitives/Tabs';
import { Pagination, type PaneSpawnEntry, PaneTabBar, type PaneTabItem } from '../../../primitives';
import { Bot, FolderOpen, GitBranch, Globe, Terminal } from '../../../primitives/icon';
import { VerticalTabList } from '../../../primitives/tabs/VerticalTabList';
import type { ComponentDocEntry } from '../types';

export const layoutDocs: readonly ComponentDocEntry[] = [
  {
    id: 'pane-tab-bar',
    name: 'PaneTabBar',
    section: 'layout',
    status: 'canonical',
    summary:
      'Zero-shift corner-pinned 36px tab strip shared by RightSplitHost and BottomDrawerHost, with 10×10 radial-gradient outward scoops and hover icon-to-close swap.',
    importStatement:
      "import { PaneTabBar, type PaneTabItem, type PaneSpawnEntry } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/tabs/PaneTabBar.tsx',
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Accessible label for the tablist.' },
      {
        name: 'tabs',
        type: 'readonly PaneTabItem[]',
        description: 'Tab descriptors ({ id, kind, label, icon?, closable? }).',
      },
      { name: 'activeTabId', type: 'string | null', description: 'Currently active tab ID.' },
      {
        name: 'spawnEntries',
        type: 'readonly PaneSpawnEntry[]',
        description: 'Registry items shown in the + origin-bloom menu.',
      },
      {
        name: 'onSelectTab',
        type: '(tabId: string) => void',
        description: 'Called when a tab is clicked.',
      },
      {
        name: 'onCloseTab',
        type: '(tabId: string) => void',
        description: 'Called on close button or middle-click.',
      },
      {
        name: 'onSpawn',
        type: '(kind: string) => void',
        description: 'Spawns directly if 1 entry, else from + menu.',
      },
    ],
    guidelines: {
      doUse: [
        'Use inside RightSplitHost and BottomDrawerHost so all workspace panes share one tab grammar.',
        'Provide real Hugeicons in each PaneTabItem.icon so hover smoothly swaps the icon for the close X.',
      ],
      avoid: [
        'Do not pass bg-* surface classes via headerClass (violates shadcn/no-restyle).',
        'Do not use PaneTabBar for inline card/panel tabs — use Tabs or SegmentedControl instead.',
      ],
    },
    playground: () => {
      const [tabs, setTabs] = createSignal<PaneTabItem[]>([
        {
          id: 'browser',
          kind: 'browser',
          label: 'Browser Preview',
          icon: () => <Globe class="w-3.5 h-3.5" />,
          closable: true,
        },
        {
          id: 'diff',
          kind: 'diff',
          label: 'Git Diff — tokens.css',
          icon: () => <GitBranch class="w-3.5 h-3.5" />,
          closable: true,
        },
        {
          id: 'term',
          kind: 'terminal',
          label: 'PowerShell',
          icon: () => <Terminal class="w-3.5 h-3.5" />,
          closable: true,
        },
      ]);
      const [activeId, setActiveId] = createSignal('browser');

      const spawnEntries: readonly PaneSpawnEntry[] = [
        { kind: 'browser', label: 'New Browser Tab', icon: () => <Globe class="w-3.5 h-3.5" /> },
        { kind: 'diff', label: 'Git Diff', icon: () => <GitBranch class="w-3.5 h-3.5" /> },
        { kind: 'terminal', label: 'Terminal', icon: () => <Terminal class="w-3.5 h-3.5" /> },
      ];

      const handleSpawn = (kind: string) => {
        const nextId = `${kind}-${Date.now()}`;
        const labelMap: Record<string, string> = {
          browser: 'Browser Tab',
          diff: 'Diff View',
          terminal: 'Terminal',
        };
        const iconMap: Record<string, () => ReturnType<typeof Globe>> = {
          browser: () => <Globe class="w-3.5 h-3.5" />,
          diff: () => <GitBranch class="w-3.5 h-3.5" />,
          terminal: () => <Terminal class="w-3.5 h-3.5" />,
        };
        setTabs((prev) => [
          ...prev,
          { id: nextId, kind, label: labelMap[kind] ?? kind, icon: iconMap[kind], closable: true },
        ]);
        setActiveId(nextId);
      };

      const handleClose = (tabId: string) => {
        setTabs((prev) => {
          const next = prev.filter((item) => item.id !== tabId);
          const first = next[0];
          if (activeId() === tabId && first) {
            setActiveId(first.id);
          }
          return next;
        });
      };

      return (
        <div class="rounded-panel border border-solid border-border-subtle bg-bg-subtle overflow-hidden">
          <PaneTabBar
            ariaLabel="Workspace pane tabs"
            tabs={tabs()}
            activeTabId={activeId()}
            spawnEntries={spawnEntries}
            onSelectTab={setActiveId}
            onCloseTab={handleClose}
            onSpawn={handleSpawn}
            onSplitRight={() => handleSpawn('diff')}
          />
          <div class="bg-bg-canvas p-4 text-caption text-fg-muted">
            Active tab: <span class="font-code text-fg-primary">{activeId()}</span> — hover any tab
            icon to reveal its close button, or click{' '}
            <span class="font-code text-fg-primary">+</span>.
          </div>
        </div>
      );
    },
  },
  {
    id: 'tabs',
    name: 'Tabs',
    section: 'layout',
    status: 'canonical',
    summary:
      'Unified hairline-underlined inline tab switcher in two sizes (regular 36px, compact 28px) with VerticalTabList-matched hover tint, active fill, and soft-spring sliding accent line.',
    importStatement: "import { Tabs } from '../components/primitives/Tabs';",
    sourcePath: 'packages/ui/src/components/primitives/Tabs.tsx',
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Accessible label for the tablist.' },
      {
        name: 'tabs',
        type: 'readonly TabItem<T>[]',
        description: '{ id, label, panel, disabled? }.',
      },
      { name: 'value', type: 'T', description: 'Controlled active tab ID.' },
      {
        name: 'size',
        type: '"regular" | "compact"',
        defaultValue: '"regular"',
        description: '36px regular or 28px compact (legacy variant="compact" maps to size="compact").',
      },
      { name: 'onChange', type: '(next: T) => void', description: 'Called on tab selection.' },
    ],
    playground: () => {
      const [activeTab, setActiveTab] = createSignal<'overview' | 'props' | 'notes'>('overview');
      return (
        <Tabs
          ariaLabel="Regular tabs demo"
          size="regular"
          value={activeTab()}
          onChange={setActiveTab}
          tabs={[
            {
              id: 'overview',
              label: 'Overview',
              panel: 'Regular (36px) tab panel content with spring-animated accent line.',
            },
            { id: 'props', label: 'Props', panel: 'Props and defaults live here.' },
            { id: 'notes', label: 'Notes', panel: 'Design notes & invariants.' },
          ]}
        />
      );
    },
    examples: [
      {
        title: 'Compact Size (28px)',
        description: '28px compact size for dense output panels, GenUI blocks, and inspectors.',
        render: () => {
          const [compactTab, setCompactTab] = createSignal<'stdout' | 'stderr' | 'diff'>('stdout');
          return (
            <Tabs
              ariaLabel="Compact tabs demo"
              size="compact"
              value={compactTab()}
              onChange={setCompactTab}
              tabs={[
                { id: 'stdout', label: 'Stdout', panel: 'All 42 assertions passed.' },
                { id: 'stderr', label: 'Stderr', panel: 'No warnings emitted.' },
                { id: 'diff', label: 'Diff', panel: '3 files changed.' },
              ]}
            />
          );
        },
      },
    ],
  },
  {
    id: 'vertical-tab-list',
    name: 'VerticalTabList',
    section: 'layout',
    status: 'drift',
    summary:
      'Grouped vertical navigation rail with optional spring-animated accent line, used inside IndexTabsHost and ListDetailHost.',
    importStatement: "import { VerticalTabList } from '../primitives/tabs/VerticalTabList';",
    sourcePath: 'packages/ui/src/primitives/tabs/VerticalTabList.tsx',
    driftNote:
      'Drift #7: Omitted from packages/ui/src/primitives/tabs/index.ts barrel — consumers must import the file path directly.',
    props: [
      {
        name: 'items',
        type: 'readonly VerticalTabItem[]',
        description: 'Rows ({ id, label, icon?, detail?, group? }).',
      },
      { name: 'activeId', type: 'string | null', description: 'Currently selected row ID.' },
      {
        name: 'variant',
        type: '"list" | "index"',
        defaultValue: '"list"',
        description: 'Flat list or grouped index rail.',
      },
      {
        name: 'activeLine',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Sliding accent indicator on index variant.',
      },
      {
        name: 'activation',
        type: '"automatic" | "manual"',
        defaultValue: '"automatic"',
        description: 'Keyboard arrow-key activation mode.',
      },
    ],
    playground: () => {
      const [active, setActive] = createSignal('models');
      const group = { id: 'core', label: 'Workspace' };
      return (
        <div class="max-w-sidebar rounded-panel border border-solid border-border-subtle bg-bg-canvas p-2">
          <VerticalTabList
            ariaLabel="Sample settings nav"
            variant="index"
            activeLine
            activeId={active()}
            onSelect={setActive}
            items={[
              {
                id: 'models',
                label: 'Models & Effort',
                icon: () => <Bot class="w-4 h-4" />,
                group,
              },
              {
                id: 'editor',
                label: 'Editor & Diff',
                icon: () => <FolderOpen class="w-4 h-4" />,
                group,
              },
              {
                id: 'terminal',
                label: 'Terminal Profiles',
                icon: () => <Terminal class="w-4 h-4" />,
                group,
              },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'pagination',
    name: 'Pagination',
    section: 'layout',
    status: 'canonical',
    summary: 'Compact page stepper shared by paginated DataTable and GenUI Table blocks.',
    importStatement: "import { Pagination } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/Pagination.tsx',
    props: [
      { name: 'page', type: 'number', description: '1-based current page number.' },
      { name: 'totalPages', type: 'number', description: 'Total page count.' },
      {
        name: 'onPageChange',
        type: '(page: number) => void',
        description: 'Called when user navigates pages.',
      },
    ],
    playground: () => {
      const [page, setPage] = createSignal(2);
      return (
        <div class="flex items-center justify-between gap-3">
          <span class="text-caption text-fg-muted">
            Page <span class="font-code text-fg-primary">{page()}</span> of 8
          </span>
          <Pagination page={page()} totalPages={8} onPageChange={setPage} />
        </div>
      );
    },
  },
];
