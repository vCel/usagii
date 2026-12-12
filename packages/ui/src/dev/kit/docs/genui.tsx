import { createSignal } from 'solid-js';
import {
  GenUiArchitectureStack,
  GenUiChart,
  type GenUiChartKind,
  GenUiChoice,
  GenUiCodeSnippet,
  GenUiForm,
  GenUiKeyValueCard,
  GenUiMetricBars,
  GenUiPagedPrompt,
  GenUiSecretInput,
  GenUiStatRow,
  GenUiStatusCards,
  GenUiSteps,
  GenUiTabs,
} from '../../../features/genui';
import { Button, SegmentedControl, toast } from '../../../primitives';
import type { ComponentDocEntry } from '../types';

export const genuiDocs: readonly ComponentDocEntry[] = [
  {
    id: 'genui-choice',
    name: 'GenUiChoice',
    section: 'genui',
    status: 'canonical',
    summary:
      'Interactive single- or multi-choice prompt rendered inline by the agent (supersedes legacy InlineQuestionCard), with optional free-text custom answer and attachments.',
    importStatement: "import { GenUiChoice } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiChoice.tsx',
    keywords: ['genui', 'choice', 'question', 'prompt', 'radio', 'options'],
    props: [
      { name: 'question', type: 'string', description: 'Prompt heading shown above the choices.' },
      { name: 'options', type: 'readonly GenUiChoiceOption[]', description: 'Selectable options ({ id, label, desc? }).' },
      { name: 'multiple', type: 'boolean', defaultValue: 'false', description: 'Allows selecting multiple options.' },
      { name: 'allowCustomAnswer', type: 'boolean', defaultValue: 'false', description: 'Shows an inline custom reply input.' },
      { name: 'status / onSubmit', type: 'GenUiBlockStatus / fn', description: 'Active vs submitted state and response callback.' },
    ],
    playground: () => {
      const [submitted, setSubmitted] = createSignal<unknown>(undefined);
      return (
        <div class="flex flex-col gap-3">
          <GenUiChoice
            question="Which surface grammar should floating overlays use?"
            allowCustomAnswer
            status={submitted() ? 'submitted' : 'ready'}
            submittedValue={submitted()}
            turnActive={false}
            options={[
              { id: 'floating', label: '14px Frosted Floating', desc: 'GlassPopover with blur(24px) & WebView2 cutouts' },
              { id: 'panel', label: '16px Borderless Tonal', desc: 'SectionCard & ChecklistBlock surface' },
              { id: 'row', label: '8px Compact Row', desc: 'Tooltips & stacked list items' },
            ]}
            onSubmit={async (val) => {
              setSubmitted(val);
              toast.success('Submitted GenUiChoice');
            }}
          />
          {submitted() !== undefined && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setSubmitted(undefined)}>
                Reset choice
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: 'genui-form',
    name: 'GenUiForm',
    section: 'genui',
    status: 'canonical',
    summary:
      'Dynamic multi-field form block supporting text, textarea, number, stepper, range, select, segmented, switch, checkbox, date, and color fields.',
    importStatement: "import { GenUiForm } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiForm.tsx',
    keywords: ['genui', 'form', 'fields', 'input', 'date', 'color', 'stepper'],
    props: [
      { name: 'title', type: 'string', description: 'Form card title.' },
      { name: 'fields', type: 'readonly GenUiFormField[]', description: 'Typed field descriptors (11 input types).' },
      { name: 'status / onSubmit', type: 'GenUiBlockStatus / fn', description: 'Submission lifecycle and callback.' },
    ],
    playground: () => {
      const [submitted, setSubmitted] = createSignal<unknown>(undefined);
      return (
        <div class="flex flex-col gap-3">
          <GenUiForm
            title="Configure Release Build"
            status={submitted() ? 'submitted' : 'ready'}
            submittedValue={submitted()}
            turnActive={false}
            fields={[
              { name: 'version', label: 'Target Version', type: 'text', def: '0.12.0', placeholder: 'x.y.z' },
              { name: 'channel', label: 'Channel', type: 'segmented', opts: ['stable', 'beta', 'canary'], def: 'beta' },
              { name: 'workers', label: 'Parallel Workers', type: 'stepper', min: 1, max: 12, def: 6, unit: 'workers' },
              { name: 'releaseDate', label: 'Release Date', type: 'date', def: '2026-12-15' },
              { name: 'accent', label: 'Brand Accent', type: 'color', def: '#e5a31a' },
              { name: 'sign', label: 'Sign installer', type: 'boolean', def: true },
            ]}
            onSubmit={async (val) => {
              setSubmitted(val);
              toast.success('Submitted GenUiForm');
            }}
          />
          {submitted() !== undefined && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setSubmitted(undefined)}>
                Reset form
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: 'genui-paged-prompt',
    name: 'GenUiPagedPrompt',
    section: 'genui',
    status: 'canonical',
    summary:
      'Multi-step wizard prompt walking the user through sequential choice, multi-choice, and text questions inside one compact card.',
    importStatement: "import { GenUiPagedPrompt } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiPagedPrompt.tsx',
    keywords: ['genui', 'wizard', 'paged', 'steps', 'prompt'],
    props: [
      { name: 'title', type: 'string', description: 'Wizard heading.' },
      { name: 'pages', type: 'readonly GenUiPagedPromptPage[]', description: 'Ordered prompt steps (choice | multi-choice | text).' },
      { name: 'status / onSubmit', type: 'GenUiBlockStatus / fn', description: 'Submission lifecycle and callback.' },
    ],
    playground: () => {
      const [submitted, setSubmitted] = createSignal<unknown>(undefined);
      return (
        <div class="flex flex-col gap-3">
          <GenUiPagedPrompt
            title="New Subagent Wizard"
            status={submitted() ? 'submitted' : 'ready'}
            submittedValue={submitted()}
            turnActive={false}
            pages={[
              {
                id: 'role',
                question: 'What role should this worker take?',
                kind: 'choice',
                opts: [
                  { id: 'explore', label: 'Explore (read-only)' },
                  { id: 'implementer', label: 'Implementer' },
                  { id: 'reviewer', label: 'Reviewer' },
                ],
              },
              {
                id: 'tools',
                question: 'Which capabilities should be enabled?',
                kind: 'multi-choice',
                opts: [
                  { id: 'read', label: 'Read files' },
                  { id: 'tests', label: 'Run tests' },
                  { id: 'diff', label: 'Git diff' },
                ],
              },
              { id: 'notes', question: 'Any extra instructions?', kind: 'text', placeholder: 'e.g. Never modify migrations' },
            ]}
            onSubmit={async (val) => {
              setSubmitted(val);
              toast.success('Submitted GenUiPagedPrompt');
            }}
          />
          {submitted() !== undefined && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setSubmitted(undefined)}>
                Reset wizard
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: 'genui-secret-input',
    name: 'GenUiSecretInput',
    section: 'genui',
    status: 'canonical',
    summary:
      'Masked ephemeral secret input block for API keys and tokens — never echoed back to the chat transcript.',
    importStatement: "import { GenUiSecretInput } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiSecretInput.tsx',
    keywords: ['genui', 'secret', 'password', 'token', 'api key'],
    props: [
      { name: 'title / description', type: 'string', description: 'Prompt heading and explanation.' },
      { name: 'envVar', type: 'string', description: 'Optional target environment variable name.' },
      { name: 'status / onSubmit', type: 'GenUiBlockStatus / fn', description: 'Submission lifecycle and callback.' },
    ],
    playground: () => {
      const [submitted, setSubmitted] = createSignal<unknown>(undefined);
      return (
        <div class="flex flex-col gap-3">
          <GenUiSecretInput
            title="Provide Deploy Token"
            envVar="CLOUDFLARE_API_TOKEN"
            description="Used once for this session's preview deployment."
            status={submitted() ? 'submitted' : 'ready'}
            submittedValue={submitted()}
            turnActive={false}
            onSubmit={async (val) => {
              setSubmitted(val);
              toast.success('Secret submitted (redacted)');
            }}
          />
          {submitted() !== undefined && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setSubmitted(undefined)}>
                Reset secret input
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: 'genui-chart',
    name: 'GenUiChart',
    section: 'genui',
    status: 'canonical',
    summary:
      'Pure-SVG tokenized data charts supporting bar, line, donut, and radar modes with interactive hover tooltips.',
    importStatement: "import { GenUiChart } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiChart.tsx',
    keywords: ['genui', 'chart', 'bar', 'line', 'donut', 'radar', 'svg'],
    props: [
      { name: 'kind', type: '"bar" | "line" | "donut" | "radar"', description: 'Chart visualization type.' },
      { name: 'labels', type: 'readonly string[]', description: 'Category or axis labels.' },
      { name: 'series', type: 'readonly GenUiChartSeries[]', description: 'Data series ({ name, values, tone? }).' },
    ],
    playground: () => {
      const [kind, setKind] = createSignal<GenUiChartKind>('bar');
      return (
        <div class="flex flex-col gap-3">
          <GenUiChart
            title="Verification Duration by Suite (s)"
            kind={kind()}
            labels={['Tokens', 'Biome', 'TSC', 'Core', 'UI']}
            series={[
              { name: 'Current', values: [0.4, 1.2, 2.8, 14, 19], tone: 'accent' },
              { name: 'Baseline', values: [0.5, 1.5, 3.6, 18, 24], tone: 'info' },
            ]}
            caption="Lower is faster."
          />
          <SegmentedControl
            ariaLabel="Chart kind"
            compact
            value={kind()}
            onChange={setKind}
            options={[
              { value: 'bar', label: 'bar' },
              { value: 'line', label: 'line' },
              { value: 'donut', label: 'donut' },
              { value: 'radar', label: 'radar' },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'genui-metric-bars',
    name: 'GenUiMetricBars & GenUiStatRow',
    section: 'genui',
    status: 'canonical',
    summary:
      'Proportional horizontal metric bars and KPI stat strip with directional delta indicators.',
    importStatement: "import { GenUiMetricBars, GenUiStatRow } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiMetricBars.tsx',
    keywords: ['genui', 'metrics', 'bars', 'kpi', 'stats', 'delta'],
    props: [
      { name: 'GenUiMetricBars.items', type: 'readonly GenUiMetricBarItem[]', description: '{ label, value, display?, tone? }.' },
      { name: 'GenUiStatRow.items', type: 'readonly GenUiStatItem[]', description: '{ value, label, delta?, deltaDir? }.' },
    ],
    playground: () => (
      <div class="flex flex-col gap-4">
        <GenUiStatRow
          title="Component Kit Health"
          items={[
            { value: '70+', label: 'Doc Pages', delta: '+18', deltaDir: 'up' },
            { value: '0', label: 'Radius Drift', delta: 'resolved', deltaDir: 'up' },
            { value: '68', label: 'Color Tokens', delta: 'WCAG AA', deltaDir: 'flat' },
          ]}
        />
        <GenUiMetricBars
          title="Bundle Share by Layer"
          items={[
            { label: 'Primitives', value: 82, display: '82%', tone: 'accent' },
            { label: 'Features', value: 58, display: '58%', tone: 'info' },
            { label: 'Legacy', value: 14, display: '14%', tone: 'warning' },
          ]}
        />
      </div>
    ),
  },
  {
    id: 'genui-status-cards',
    name: 'GenUiStatusCards & GenUiKeyValueCard',
    section: 'genui',
    status: 'canonical',
    summary:
      'Status summary cards with semantic badges & bullet points, paired with structured key-value inspection cards.',
    importStatement: "import { GenUiStatusCards, GenUiKeyValueCard } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiStatusCards.tsx',
    keywords: ['genui', 'status', 'cards', 'keyvalue', 'summary'],
    props: [
      { name: 'GenUiStatusCards.items', type: 'readonly GenUiStatusCardItem[]', description: '{ title, badge?, tone?, description?, bullets? }.' },
      { name: 'GenUiKeyValueCard.items', type: 'readonly GenUiKeyValueItem[]', description: '{ k, v } pairs supporting inline :badge[...] markup.' },
    ],
    playground: () => (
      <div class="flex flex-col gap-4">
        <GenUiStatusCards
          title="Release Readiness"
          items={[
            {
              title: 'UI Primitives',
              badge: 'Ready',
              tone: 'success',
              description: 'All concentric radius and motion invariants verified.',
              bullets: ['Zero pixel shift on buttons', 'Zero-snap SectionCard collapse'],
            },
            {
              title: 'Integration Suite',
              badge: 'Pending',
              tone: 'warning',
              description: 'Deferred until UI polish pass concludes.',
            },
          ]}
        />
        <GenUiKeyValueCard
          title="Active Branch"
          items={[
            { k: 'Branch', v: 'docs/component-library-and-radii' },
            { k: 'Target', v: 'dev :badge[PR #72|info]' },
            { k: 'Token Gate', v: ':badge[Passing|success]' },
          ]}
        />
      </div>
    ),
  },
  {
    id: 'genui-steps',
    name: 'GenUiSteps & GenUiArchitectureStack',
    section: 'genui',
    status: 'canonical',
    summary:
      'Ordered vertical step timelines and layered system architecture stack diagrams rendered inline.',
    importStatement: "import { GenUiSteps, GenUiArchitectureStack } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiSteps.tsx',
    keywords: ['genui', 'steps', 'timeline', 'architecture', 'layers'],
    props: [
      { name: 'GenUiSteps.items', type: 'readonly GenUiStepItem[]', description: '{ title, description?, badge?, tone? }.' },
      { name: 'GenUiArchitectureStack.layers', type: 'readonly GenUiArchitectureLayer[]', description: 'Stacked horizontal architecture bands.' },
    ],
    playground: () => (
      <div class="flex flex-col gap-4">
        <GenUiSteps
          title="Release Flow"
          items={[
            { title: 'Topic branch → dev', description: 'PR against dev runs verify:ci.', badge: 'Done', tone: 'success' },
            { title: 'Version bump', description: 'bun run version:bump syncs all 7 manifests.', badge: 'Next', tone: 'info' },
            { title: 'Tag & Release', description: 'Push vX.Y.Z tag on main for NSIS build.', badge: 'Queued', tone: 'neutral' },
          ]}
        />
        <GenUiArchitectureStack
          title="UI Layer Boundaries"
          layers={[
            { title: 'Features', tone: 'accent', columns: [{ title: 'Chat / Git / Browser', subtitle: 'Consumers only' }] },
            { title: 'Registries', tone: 'info', columns: [{ title: '10 Typed Registries', subtitle: 'Slot contracts' }] },
            { title: 'Primitives', tone: 'success', columns: [{ title: 'WorkspaceShell / PopoverPortal / Controls', subtitle: 'Zero feature imports' }] },
          ]}
        />
      </div>
    ),
  },
  {
    id: 'genui-code-snippet',
    name: 'GenUiCodeSnippet & GenUiTabs',
    section: 'genui',
    status: 'canonical',
    summary:
      'Syntax-highlighted code block with line highlighting and copy button, plus stateful inline GenUiTabs.',
    importStatement: "import { GenUiCodeSnippet, GenUiTabs } from '../features/genui';",
    sourcePath: 'packages/ui/src/features/genui/GenUiCodeSnippet.tsx',
    keywords: ['genui', 'code', 'snippet', 'tabs', 'highlight'],
    props: [
      { name: 'GenUiCodeSnippet.code / language / filename', type: 'string', description: 'Code content, language, and header filename.' },
      { name: 'GenUiTabs.items', type: 'readonly GenUiTabEntry[]', description: '{ label, body } tab panes.' },
    ],
    playground: () => {
      const [tabState, setTabState] = createSignal<Record<string, unknown>>({ activeTab: 0 });
      return (
        <div class="flex flex-col gap-4">
          <GenUiCodeSnippet
            filename="springs.ts"
            language="typescript"
            highlightLines={[2]}
            code={`export const SPRING_PRESETS = {\n  snappy: { visualDuration: 0.22, bounce: 0.14 },\n  popover: { visualDuration: 0.3, bounce: 0.18 },\n} as const;`}
          />
          <GenUiTabs
            blockState={tabState()}
            onLocalPatch={(patch) => setTabState((prev) => ({ ...prev, ...patch }))}
            items={[
              { label: 'Overview', body: 'GenUiTabs persists active tab index via blockState.' },
              { label: 'Usage', body: 'Shared across agent comparison cards and inline docs.' },
            ]}
          />
        </div>
      );
    },
  },
];
