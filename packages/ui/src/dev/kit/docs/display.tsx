import { createSignal } from 'solid-js';
import { Badge, type BadgeTone } from '../../../components/primitives/Badge';
import {
  ActionCardGrid,
  Button,
  ChoiceCardGrid,
  CommitGraph,
  DataTable,
  EmptyState,
  InfoCardGrid,
  MiddleTruncate,
  ProgressBar,
  type ProgressBarTone,
  RangeSlider,
  SectionCard,
  SegmentedControl,
  toast,
  UsageMeter,
  UsageMeterBar,
  UsageMeterSparkbar,
} from '../../../primitives';
import { Bot, Cpu, FolderOpen, GitBranch, Sparkles } from '../../../primitives/icon';
import type { ComponentDocEntry } from '../types';

export const displayDocs: readonly ComponentDocEntry[] = [
  {
    id: 'badge',
    name: 'Badge',
    section: 'display',
    status: 'drift',
    summary: 'Pill status badge with 6 tones. Warning tone enforces accessible "Warning:" prefix.',
    importStatement: "import { Badge } from '../components/primitives/Badge';",
    sourcePath: 'packages/ui/src/components/primitives/Badge.tsx',
    driftNote:
      'Drift #2 & #4: 5 divergent tone unions exist across primitives, and 7 ad-hoc badge CSS classes coexist in index.css.',
    props: [
      {
        name: 'tone',
        type: '"neutral"|"info"|"success"|"warning"|"error"|"elevated"',
        defaultValue: '"neutral"',
        description: 'Semantic palette.',
      },
      {
        name: 'interactive',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Adds interactive hover/focus styling.',
      },
    ],
    playground: () => {
      const [tone, setTone] = createSignal<BadgeTone>('success');
      return (
        <div class="flex flex-col gap-3">
          <div class="flex items-center justify-center rounded-control border border-solid border-border-subtle bg-bg-canvas p-5">
            <Badge tone={tone()}>{tone() === 'warning' ? 'quota low' : `Status: ${tone()}`}</Badge>
          </div>
          <SegmentedControl
            ariaLabel="Badge tone"
            compact
            value={tone()}
            onChange={setTone}
            options={[
              { value: 'neutral', label: 'neutral' },
              { value: 'info', label: 'info' },
              { value: 'success', label: 'success' },
              { value: 'warning', label: 'warning' },
              { value: 'error', label: 'error' },
              { value: 'elevated', label: 'elevated' },
            ]}
          />
        </div>
      );
    },
    examples: [
      {
        title: 'All Tones Side-by-Side',
        render: () => (
          <div class="flex flex-wrap items-center gap-2">
            <Badge tone="neutral">neutral</Badge>
            <Badge tone="info">info</Badge>
            <Badge tone="success">success</Badge>
            <Badge tone="warning">quota low</Badge>
            <Badge tone="error">failed</Badge>
            <Badge tone="elevated">elevated</Badge>
          </div>
        ),
      },
    ],
  },
  {
    id: 'section-card',
    name: 'SectionCard',
    section: 'display',
    status: 'canonical',
    summary:
      '20px --ura-radius-card container with idle, static header, and collapsible (<Collapse />) modes.',
    importStatement: "import { SectionCard } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/SectionCard.tsx',
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Accessible region label.' },
      { name: 'title', type: 'string', description: 'Optional card heading.' },
      {
        name: 'collapsible',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Toggles body with Collapse.',
      },
      {
        name: 'defaultOpen',
        type: 'boolean',
        defaultValue: 'true',
        description: 'Initial open state.',
      },
    ],
    playground: () => (
      <SectionCard
        ariaLabel="Collapsible section"
        title="Collapsible SectionCard"
        collapsible
        defaultOpen
      >
        <p class="m-0 text-caption text-fg-secondary">
          Base surface for ProjectDetailsCard, TaskListCard, and SubagentsListCard in the Inspector.
        </p>
      </SectionCard>
    ),
  },
  {
    id: 'choice-card-grid',
    name: 'ChoiceCardGrid',
    section: 'display',
    status: 'canonical',
    summary:
      '148px tall selection cards (min 260px, 12px radius) with 2px honey-gold selection ring and badges.',
    importStatement: "import { ChoiceCardGrid } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/ChoiceCardGrid.tsx',
    playground: () => {
      const [selected, setSelected] = createSignal<string | null>('official');
      return (
        <ChoiceCardGrid
          ariaLabel="Auth route choice"
          value={selected()}
          onChange={setSelected}
          items={[
            {
              id: 'official',
              label: 'Official Binary Route',
              description: 'Uses signed local CLI credentials and managed updates.',
              badges: [{ label: 'Recommended', tone: 'success' }],
            },
            {
              id: 'direct',
              label: 'Direct API Key Route',
              description: 'Connect to custom OpenAI-compatible or Anthropic endpoints.',
              badges: [{ label: 'BYOK', tone: 'info' }],
            },
          ]}
        />
      );
    },
  },
  {
    id: 'action-card-grid',
    name: 'ActionCardGrid',
    section: 'display',
    status: 'canonical',
    summary:
      'Actionable card grid (72px default, 120px tall) with optional dashed leading add-card.',
    importStatement: "import { ActionCardGrid } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/ActionCardGrid.tsx',
    playground: () => (
      <ActionCardGrid
        ariaLabel="Subagent actions"
        onOpen={(id) => toast.info(`Opened ${id}`)}
        leadingAction={{
          label: 'New Subagent',
          description: 'Add a specialized worker',
          onClick: () => toast.info('Add subagent'),
        }}
        items={[
          {
            id: 'explore',
            label: 'Explore Scout',
            description: 'Read-only codebase mapping',
            chips: [{ label: 'read-only' }, { label: 'fast', tone: 'success' }],
            leading: () => <Bot class="w-4 h-4" />,
          },
          {
            id: 'verifier',
            label: 'Test Runner',
            description: 'Runs changed tests and reports failures',
            chips: [{ label: 'verify', tone: 'info' }],
            leading: () => <Cpu class="w-4 h-4" />,
          },
        ]}
      />
    ),
  },
  {
    id: 'info-card-grid',
    name: 'InfoCardGrid',
    section: 'display',
    status: 'canonical',
    summary: '2–3 column KPI & info cards with 28×28px icon squircles and optional summary chips.',
    importStatement: "import { InfoCardGrid } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/InfoCardGrid.tsx',
    playground: () => (
      <InfoCardGrid
        chips={['Solid 2.0', 'WCAG AA']}
        items={[
          {
            title: 'Primitives',
            metric: '122',
            metricContext: '103 + 19 legacy',
            tone: 'accent',
            icon: () => <Sparkles class="w-4 h-4" />,
          },
          {
            title: 'Registries',
            metric: '10',
            metricContext: '1 omitted from barrel',
            tone: 'info',
            icon: () => <GitBranch class="w-4 h-4" />,
          },
          {
            title: 'Drift Items',
            metric: '11',
            metricContext: '4 high · 5 med · 2 low',
            tone: 'warning',
          },
        ]}
      />
    ),
  },
  {
    id: 'usage-meter',
    name: 'UsageMeter',
    section: 'display',
    status: 'canonical',
    summary:
      'Quota/credit ring meters, linear threshold bars, and sparkbars (≥50% success, 21–49% warning, ≤20% error).',
    importStatement:
      "import { UsageMeter, UsageMeterBar, UsageMeterSparkbar } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/UsageMeter.tsx',
    playground: () => (
      <div class="flex flex-col gap-4">
        <div class="flex flex-wrap items-center gap-4">
          <UsageMeter billing="quota" shortPctLeft={82} weeklyPctLeft={64} size="md" />
          <UsageMeter billing="quota" shortPctLeft={34} weeklyPctLeft={48} size="md" />
          <UsageMeter billing="quota" shortPctLeft={12} weeklyPctLeft={18} size="md" />
        </div>
        <UsageMeterBar pctLeft={76} />
        <UsageMeterSparkbar values={[24, 38, 62, 48, 84, 71, 56]} tone="info" />
      </div>
    ),
  },
  {
    id: 'progress-bar',
    name: 'ProgressBar',
    section: 'display',
    status: 'canonical',
    summary: '6px pill progress track supporting 6 semantic tones.',
    importStatement: "import { ProgressBar } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/ProgressBar.tsx',
    playground: () => {
      const [val, setVal] = createSignal(68);
      const [tone, setTone] = createSignal<ProgressBarTone>('accent');
      return (
        <div class="flex flex-col gap-3">
          <ProgressBar value={val()} tone={tone()} ariaLabel="Demo progress" />
          <RangeSlider
            ariaLabel="Progress value"
            label="Value"
            value={val()}
            valueText={`${val()}%`}
            onChange={setVal}
          />
          <SegmentedControl
            ariaLabel="Progress tone"
            compact
            value={tone()}
            onChange={setTone}
            options={[
              { value: 'neutral', label: 'neutral' },
              { value: 'accent', label: 'accent' },
              { value: 'info', label: 'info' },
              { value: 'success', label: 'success' },
              { value: 'warning', label: 'warning' },
              { value: 'error', label: 'error' },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'data-table',
    name: 'DataTable',
    section: 'display',
    status: 'canonical',
    summary:
      'Sortable data table cycling asc → desc → unsorted with inline :badge[label|tone] cell markup.',
    importStatement: "import { DataTable } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/DataTable.tsx',
    playground: () => (
      <DataTable
        sortable
        columns={['Primitive', 'Layer', 'Status']}
        rows={[
          ['PaneTabBar', 'primitives/tabs', ':badge[canonical|success]'],
          ['ModalShell', 'primitives/modal', ':badge[canonical|success]'],
          ['Dialog', 'components/primitives', ':badge[legacy|warning]'],
          ['Tooltip', 'components/primitives', ':badge[drift|warning]'],
        ]}
      />
    ),
  },
  {
    id: 'commit-graph',
    name: 'CommitGraph',
    section: 'display',
    status: 'canonical',
    summary:
      'Multi-lane (MAX_LANES = 5) SVG git commit graph with refs, diff stats, and keyboard-focusable rows.',
    importStatement: "import { CommitGraph } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/CommitGraph.tsx',
    playground: () => (
      <CommitGraph
        title="Recent History"
        subtitle="dev"
        statusLabel="Clean"
        onSelectCommit={(id) => toast.info(`Selected commit ${id}`)}
        items={[
          {
            id: 'c3',
            shortId: 'a1b2c3d',
            title: 'docs: structure live component library per component',
            author: 'peter',
            timeLabel: '2m ago',
            parents: ['c2'],
            refs: ['HEAD', 'dev'],
            filesChanged: 6,
            additions: 420,
            deletions: 18,
            tone: 'accent',
          },
          {
            id: 'c2',
            shortId: 'e4f5a6b',
            title: 'fix(ui): align PaneTabBar outward scoops',
            author: 'peter',
            timeLabel: '1h ago',
            parents: ['c1'],
            filesChanged: 2,
            additions: 34,
            deletions: 12,
            tone: 'success',
          },
          {
            id: 'c1',
            shortId: '9876543',
            title: 'chore: Solid 2.0 dev build guardrails',
            author: 'peter',
            timeLabel: '3h ago',
            filesChanged: 4,
            additions: 90,
            deletions: 45,
          },
        ]}
      />
    ),
  },
  {
    id: 'empty-state',
    name: 'EmptyState & MiddleTruncate',
    section: 'display',
    status: 'canonical',
    summary:
      'Centered empty placeholder with 40×40px icon well, and MiddleTruncate preserving head…tail of long paths.',
    importStatement: "import { EmptyState, MiddleTruncate } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/EmptyState.tsx',
    playground: () => (
      <div class="flex flex-col gap-4">
        <EmptyState
          compact
          icon={<FolderOpen class="w-4 h-4" />}
          title="No active worktrees"
          description="Create a topic branch from dev to start isolated work."
          action={
            <Button size="sm" variant="secondary" onClick={() => toast.info('Create worktree')}>
              New Worktree
            </Button>
          }
        />
        <div class="max-w-sidebar font-code text-caption text-fg-primary">
          <MiddleTruncate text="packages/ui/src/primitives/webview-surface/WebViewPopoverBackdrop.tsx" />
        </div>
      </div>
    ),
  },
];
