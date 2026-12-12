import { createSignal } from 'solid-js';
import {
  ActionCardGrid,
  Badge,
  type BadgeShape,
  type BadgeSize,
  type BadgeTone,
  type BadgeVariant,
  Button,
  ChoiceCardGrid,
  CommitGraph,
  DataTable,
  EmptyState,
  InfoCardGrid,
  MediaCard,
  MiddleTruncate,
  ProgressBar,
  type ProgressBarTone,
  RangeSlider,
  SectionCard,
  SegmentedControl,
  Switch,
  ThemeSwatchPreview,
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
    status: 'canonical',
    summary:
      'Borderless tonal or solid status badge across 7 semantic tones, 2 sizes (xs/sm), and pill/square shapes. Warning enforces accessible "Warning:" prefix (R6).',
    importStatement: "import { Badge } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/Badge.tsx',
    props: [
      {
        name: 'tone',
        type: '"neutral" | "accent" | "info" | "success" | "warning" | "error" | "elevated"',
        defaultValue: '"neutral"',
        description: 'Semantic palette.',
      },
      {
        name: 'size',
        type: '"xs" | "sm"',
        defaultValue: '"sm"',
        description: 'Compact 18px (xs) vs default 20px (sm).',
      },
      {
        name: 'variant',
        type: '"subtle" | "solid"',
        defaultValue: '"subtle"',
        description: 'Borderless tonal tint or high-contrast solid fill.',
      },
      {
        name: 'shape',
        type: '"pill" | "square"',
        defaultValue: '"pill"',
        description: '9999px pill vs 8px rounded-row badge.',
      },
      {
        name: 'showIcon',
        type: 'boolean',
        defaultValue: 'true',
        description: 'Toggle leading semantic icon (always shown on warning per R6).',
      },
      {
        name: 'interactive',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Adds focus ring and snappy spring press feedback.',
      },
      {
        name: 'disabled / loading / error',
        type: 'boolean / string',
        description: 'Disabled state, loading note, or inline error note.',
      },
    ],
    playground: () => {
      const [tone, setTone] = createSignal<BadgeTone>('success');
      const [size, setSize] = createSignal<BadgeSize>('sm');
      const [variant, setVariant] = createSignal<BadgeVariant>('subtle');
      const [shape, setShape] = createSignal<BadgeShape>('pill');
      const [showIcon, setShowIcon] = createSignal(true);
      const [interactive, setInteractive] = createSignal(false);
      return (
        <div class="flex flex-col gap-3">
          <div class="flex items-center justify-center rounded-control border border-solid border-border-subtle bg-bg-canvas p-5">
            <Badge
              tone={tone()}
              size={size()}
              variant={variant()}
              shape={shape()}
              showIcon={showIcon()}
              interactive={interactive()}
            >
              {tone() === 'warning' ? 'quota low' : `Status: ${tone()}`}
            </Badge>
          </div>
          <SegmentedControl
            ariaLabel="Badge tone"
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
              { value: 'elevated', label: 'elevated' },
            ]}
          />
          <div class="flex flex-wrap items-center gap-3">
            <SegmentedControl
              ariaLabel="Badge variant"
              compact
              value={variant()}
              onChange={setVariant}
              options={[
                { value: 'subtle', label: 'subtle' },
                { value: 'solid', label: 'solid' },
              ]}
            />
            <SegmentedControl
              ariaLabel="Badge size"
              compact
              value={size()}
              onChange={setSize}
              options={[
                { value: 'xs', label: 'xs' },
                { value: 'sm', label: 'sm' },
              ]}
            />
            <SegmentedControl
              ariaLabel="Badge shape"
              compact
              value={shape()}
              onChange={setShape}
              options={[
                { value: 'pill', label: 'pill' },
                { value: 'square', label: 'square' },
              ]}
            />
            <Switch label="Icon" checked={showIcon()} onChange={setShowIcon} />
            <Switch label="Interactive" checked={interactive()} onChange={setInteractive} />
          </div>
        </div>
      );
    },
    examples: [
      {
        title: 'All 7 Tones — Subtle & Solid',
        render: () => (
          <div class="flex flex-col gap-3">
            <div class="flex flex-wrap items-center gap-2">
              <Badge tone="neutral">neutral</Badge>
              <Badge tone="accent">accent</Badge>
              <Badge tone="info">info</Badge>
              <Badge tone="success">success</Badge>
              <Badge tone="warning">quota low</Badge>
              <Badge tone="error">failed</Badge>
              <Badge tone="elevated">elevated</Badge>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <Badge variant="solid" tone="neutral">neutral</Badge>
              <Badge variant="solid" tone="accent">accent</Badge>
              <Badge variant="solid" tone="info">info</Badge>
              <Badge variant="solid" tone="success">success</Badge>
              <Badge variant="solid" tone="warning">quota low</Badge>
              <Badge variant="solid" tone="error">failed</Badge>
              <Badge variant="solid" tone="elevated">elevated</Badge>
            </div>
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
      'Borderless 16px (--ura-radius-panel) tonal container with idle, static header, and zero-snap collapsible (<Collapse />) modes.',
    importStatement: "import { SectionCard } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/SectionCard.tsx',
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Accessible region label.' },
      { name: 'title', type: 'JSX.Element', description: 'Card heading.' },
      { name: 'trailing', type: 'JSX.Element', description: 'Right-aligned header badge or status.' },
      { name: 'header', type: 'JSX.Element', description: 'Custom header slot (non-idle, non-collapsible).' },
      { name: 'idle', type: 'boolean', defaultValue: 'false', description: 'Compact single-row idle card.' },
      {
        name: 'collapsible',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Turns the header into a zero-snap animated <Collapse /> disclosure.',
      },
      {
        name: 'open / defaultOpen',
        type: 'boolean',
        defaultValue: 'true',
        description: 'Controlled or initial expanded state.',
      },
      { name: 'onOpenChange', type: '(open: boolean) => void', description: 'Called on toggle.' },
    ],
    playground: () => (
      <div class="flex flex-col gap-3">
        <SectionCard
          ariaLabel="Collapsible section"
          title="Subagents"
          trailing={<Badge size="xs" tone="accent" showIcon={false}>2 active</Badge>}
          collapsible
          defaultOpen
        >
          <div class="flex items-center justify-between rounded-row bg-element-fill-rest px-2.5 py-2 text-caption text-fg-primary">
            <span>Explore UI tokens</span>
            <span class="font-code text-fg-muted">3/3</span>
          </div>
          <div class="flex items-center justify-between rounded-row bg-element-fill-rest px-2.5 py-2 text-caption text-fg-primary">
            <span>Audit badges</span>
            <span class="font-code text-fg-muted">2/4</span>
          </div>
        </SectionCard>
        <SectionCard
          ariaLabel="Idle section"
          title="Tasks"
          trailing={<span class="text-caption text-fg-muted">No active tasks</span>}
          idle
        />
      </div>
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
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Accessible radiogroup label.' },
      { name: 'items', type: 'readonly ChoiceCardItem[]', description: '{ id, label, description?, badges?, media?, disabled? }.' },
      { name: 'value', type: 'string | null', description: 'Controlled selected card ID.' },
      { name: 'busyId', type: 'string | null', description: 'Shows spinner on the card while applying.' },
      { name: 'onChange', type: '(id: string) => void', description: 'Called on card selection.' },
    ],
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
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Accessible grid label.' },
      { name: 'items', type: 'readonly ActionCardItem[]', description: '{ id, label, description?, chips?, leading?, trailing?, footer? }.' },
      { name: 'leadingAction', type: 'ActionCardLeadingAction', description: 'Optional dashed add-card at index 0.' },
      { name: 'density', type: '"default" | "tall"', defaultValue: '"default"', description: '72px default or 120px tall rows.' },
      { name: 'onOpen', type: '(id: string) => void', description: 'Called when a card is activated.' },
    ],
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
    props: [
      { name: 'items', type: 'readonly InfoCardItem[]', description: '{ title, subtitle?, metric?, metricContext?, tone?, icon? }.' },
      { name: 'chips', type: 'readonly string[]', description: 'Optional summary chips above the grid.' },
    ],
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
    props: [
      { name: 'billing', type: '"quota" | "credit" | "unbounded"', defaultValue: '"quota"', description: 'Meter display model.' },
      { name: 'shortPctLeft / weeklyPctLeft', type: 'number | null', description: 'Remaining quota percentages (0–100).' },
      { name: 'size', type: '"sm" | "md" | "lg"', defaultValue: '"md"', description: 'Ring diameter: 26px / 36px / 44px.' },
    ],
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
    props: [
      { name: 'value', type: 'number', description: 'Progress percentage clamped to 0–100.' },
      { name: 'tone', type: '"neutral"|"accent"|"info"|"success"|"warning"|"error"', defaultValue: '"info"', description: 'Semantic bar fill.' },
      { name: 'ariaLabel', type: 'string', description: 'Accessible progressbar label.' },
    ],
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
    props: [
      { name: 'columns', type: 'readonly string[]', description: 'Header column titles.' },
      { name: 'rows', type: 'readonly (readonly string[])[]', description: 'Cell rows (supports :badge[text|tone]).' },
      { name: 'sortable', type: 'boolean', defaultValue: 'false', description: 'Enables column sort cycling.' },
      { name: 'emptyMessage', type: 'string', defaultValue: '"No rows"', description: 'Fallback text when rows are empty.' },
    ],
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
    props: [
      { name: 'items', type: 'readonly CommitGraphItem[]', description: 'Commit nodes with optional parents, refs, and diff stats.' },
      { name: 'variant', type: '"default" | "inline"', defaultValue: '"default"', description: 'Standard panel or borderless inline chat card.' },
      { name: 'compact', type: 'boolean', defaultValue: 'false', description: 'Omits author column and caps ref pills for narrow cards.' },
      { name: 'onSelectCommit', type: '(id: string) => void', description: 'Makes commit rows interactive buttons.' },
    ],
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
    name: 'EmptyState',
    section: 'display',
    status: 'canonical',
    summary:
      'Centered empty placeholder with a 40×40px icon well, optional heading, explanatory copy, and action button.',
    importStatement: "import { EmptyState } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/EmptyState.tsx',
    props: [
      { name: 'description', type: 'string', description: 'Required explanatory copy.' },
      { name: 'icon', type: 'JSX.Element', description: 'Optional Hugeicons glyph inside the 40×40px well.' },
      { name: 'title', type: 'string', description: 'Optional heading above description.' },
      { name: 'action', type: 'JSX.Element', description: 'Optional primary or secondary CTA button.' },
      { name: 'compact', type: 'boolean', defaultValue: 'false', description: 'Reduces vertical padding for inline cards.' },
    ],
    playground: () => {
      const [compact, setCompact] = createSignal(false);
      return (
        <div class="flex flex-col gap-3">
          <div class="rounded-control border border-solid border-border-subtle bg-bg-canvas">
            <EmptyState
              compact={compact()}
              icon={<FolderOpen class="w-4 h-4" />}
              title="No active worktrees"
              description="Create a topic branch from dev to start isolated work."
              action={
                <Button size="sm" variant="secondary" onClick={() => toast.info('Create worktree')}>
                  New Worktree
                </Button>
              }
            />
          </div>
          <Switch label="Compact" checked={compact()} onChange={setCompact} />
        </div>
      );
    },
  },
  {
    id: 'middle-truncate',
    name: 'MiddleTruncate',
    section: 'display',
    status: 'canonical',
    summary:
      'Dynamic middle-ellipsis text primitive preserving both head and tail of long file paths or IDs via ResizeObserver.',
    importStatement: "import { MiddleTruncate } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/MiddleTruncate.tsx',
    props: [
      { name: 'text', type: 'string', description: 'Full string dynamically truncated in the middle when wider than its container.' },
      { name: 'class', type: 'string', description: 'Optional typography or color classes.' },
    ],
    playground: () => {
      const [width, setWidth] = createSignal(240);
      return (
        <div class="flex flex-col gap-4">
          <div class="flex items-center justify-center rounded-control border border-solid border-border-subtle bg-bg-canvas p-5">
            <div
              class="rounded-row bg-element-fill-rest px-3 py-2 font-code text-caption text-fg-primary"
              style={{ width: `${width()}px`, 'max-width': '100%' }}
            >
              <MiddleTruncate text="packages/ui/src/primitives/webview-surface/WebViewPopoverBackdrop.tsx" />
            </div>
          </div>
          <RangeSlider
            ariaLabel="MiddleTruncate container width"
            label={`Container width (${width()}px)`}
            min={140}
            max={440}
            step={10}
            value={width()}
            onChange={setWidth}
          />
        </div>
      );
    },
  },
  {
    id: 'media-card',
    name: 'MediaCard',
    section: 'display',
    status: 'canonical',
    summary:
      'Visual media card supporting overlay, split, and compact layouts with sanitized image URLs, badges, chips, and actions.',
    importStatement: "import { MediaCard } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/MediaCard.tsx',
    props: [
      { name: 'variant', type: '"overlay" | "split" | "compact"', defaultValue: '"split"', description: 'Card layout preset.' },
      { name: 'title / subtitle', type: 'string', description: 'Primary heading and supporting description.' },
      { name: 'badge / chips', type: 'string / readonly string[]', description: 'Optional status badge and metadata tags.' },
      { name: 'actionLabel / onAction', type: 'string / () => void', description: 'Optional call-to-action button.' },
    ],
    playground: () => (
      <MediaCard
        variant="split"
        title="Warm Usagi Theme System"
        subtitle="Concentric 4-step radii, WCAG-AA safety clamping, and expressively sprung primitives."
        badge="v1.1"
        chips={['Solid 2.0', 'Hugeicons']}
        actionLabel="Inspect"
        onAction={() => toast.info('Opened MediaCard action')}
      />
    ),
  },
  {
    id: 'theme-swatch-preview',
    name: 'ThemeSwatchPreview',
    section: 'display',
    status: 'canonical',
    summary:
      'Miniature app shell preview painted strictly from a structural SwatchPalette across icon, compact, card, and hero sizes.',
    importStatement: "import { ThemeSwatchPreview } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/ThemeSwatchPreview.tsx',
    props: [
      { name: 'palette', type: 'SwatchPalette | null', description: 'Structural palette ({ shell, canvas, surface, border, fg, fgMuted, accent, accentFg }).' },
      { name: 'size', type: '"icon" | "compact" | "card" | "hero"', defaultValue: '"card"', description: 'Preview size tier.' },
      { name: 'label / tag', type: 'string', description: 'Accessible label and optional mono corner tag.' },
    ],
    playground: () => (
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <ThemeSwatchPreview
          size="card"
          label="Warm Usagi Light"
          tag="built-in"
          palette={{
            shell: '#f1eee8',
            canvas: '#fbfaf8',
            surface: '#f4f2ee',
            border: 'rgba(31, 30, 28, 0.1)',
            fg: '#1f1e1c',
            fgMuted: '#8b857d',
            accent: '#e5a31a',
            accentFg: '#1f1e1c',
          }}
        />
        <ThemeSwatchPreview
          size="card"
          label="Warm Usagi Dark"
          tag="built-in"
          palette={{
            shell: '#111113',
            canvas: '#17171a',
            surface: '#1f1f24',
            border: 'rgba(242, 239, 233, 0.1)',
            fg: '#f2efe9',
            fgMuted: '#827d75',
            accent: '#e5a31a',
            accentFg: '#17171a',
          }}
        />
      </div>
    ),
  },
];
