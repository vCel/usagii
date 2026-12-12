import { createSignal } from 'solid-js';
import { Checkbox } from '../../../components/primitives/Checkbox';
import { Textarea } from '../../../components/primitives/Textarea';
import {
  ColorPicker,
  DatePicker,
  DetentSlider,
  InlineAttachmentBar,
  Input,
  NumberStepper,
  PropertyGroup,
  PropertyRow,
  RadioRowList,
  RangeSlider,
  ReorderList,
  SegmentedControl,
  Select,
  StickySaveBar,
  Switch,
  TagChipInput,
  toast,
} from '../../../primitives';
import type { ComponentDocEntry } from '../types';

const EFFORT_OPTIONS = [
  { id: 'low', label: 'Low', tickLabel: 'Low' },
  { id: 'medium', label: 'Medium', tickLabel: 'Med' },
  { id: 'high', label: 'High', tickLabel: 'High' },
  { id: 'xhigh', label: 'X-High', tickLabel: 'XHigh' },
  { id: 'max', label: 'Max', tickLabel: 'Max' },
] as const;

const EFFORT_TONES = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export const formDocs: readonly ComponentDocEntry[] = [
  {
    id: 'input-textarea',
    name: 'Input & Textarea',
    section: 'forms',
    status: 'canonical',
    summary:
      '36px Input (12px --ura-radius-field) with clearable/error states, and auto-growing Textarea (120–360px).',
    importStatement:
      "import { Input } from '../primitives';\nimport { Textarea } from '../components/primitives/Textarea';",
    sourcePath: 'packages/ui/src/components/primitives/Input.tsx',
    props: [
      {
        name: 'label',
        type: 'string',
        description: 'Required accessible label (hide visually with hideLabel).',
      },
      { name: 'value', type: 'string', description: 'Controlled value.' },
      {
        name: 'type',
        type: '"text" | "search" | "url" | "email" | "password"',
        defaultValue: '"text"',
        description: 'Input type.',
      },
      {
        name: 'clearable',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Shows trailing clear button when non-empty.',
      },
      { name: 'error', type: 'string', description: 'Displays inline error state.' },
    ],
    playground: () => {
      const [url, setUrl] = createSignal('https://api.usagii.dev/v1');
      const [prompt, setPrompt] = createSignal(
        'Keep changes consistent with docs/DESIGN_SYSTEM.md.',
      );
      return (
        <div class="flex flex-col gap-3">
          <Input
            label="API Base URL"
            value={url()}
            clearable
            onInput={setUrl}
            helperText="12px rounded-control radius."
          />
          <Textarea label="System Prompt" mono value={prompt()} onInput={setPrompt} />
        </div>
      );
    },
  },
  {
    id: 'select',
    name: 'Select',
    section: 'forms',
    status: 'canonical',
    summary:
      'PopoverPortal-backed listbox selector with groups, detail text, badges, and compact 28px mode.',
    importStatement: "import { Select } from '../primitives';",
    sourcePath: 'packages/ui/src/components/primitives/Select.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Required label.' },
      {
        name: 'options',
        type: 'readonly SelectOption<T>[]',
        description: '{ value, label, group?, detail?, badge?, disabled? }.',
      },
      {
        name: 'variant',
        type: '"default" | "ghost" | "icon"',
        defaultValue: '"default"',
        description: 'Trigger visual style.',
      },
      {
        name: 'compact',
        type: 'boolean',
        defaultValue: 'false',
        description: '28px height instead of 36px.',
      },
    ],
    playground: () => {
      const [model, setModel] = createSignal('claude-opus-4.6');
      return (
        <Select
          label="Default Model"
          value={model()}
          onChange={setModel}
          options={[
            { value: 'claude-opus-4.6', label: 'Claude Opus 4.6', badge: 'Recommended' },
            { value: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', detail: 'Fast agentic edits' },
            { value: 'gemini-4-neon', label: 'Gemini 4 Neon', detail: 'Long context' },
          ]}
        />
      );
    },
  },
  {
    id: 'switch-checkbox',
    name: 'Switch & Checkbox',
    section: 'forms',
    status: 'canonical',
    summary:
      '36×20px squash-spring Switch (role="switch") and 16×16px 5px-radius Checkbox with indeterminate support.',
    importStatement:
      "import { Switch } from '../primitives';\nimport { Checkbox } from '../components/primitives/Checkbox';",
    sourcePath: 'packages/ui/src/components/primitives/Switch.tsx',
    props: [
      { name: 'checked', type: 'boolean', description: 'Controlled state.' },
      {
        name: 'indeterminate',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Checkbox only: sets aria-checked="mixed".',
      },
      {
        name: 'disabled',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Disables interaction.',
      },
      { name: 'onChange', type: '(next: boolean) => void', description: 'Change callback.' },
    ],
    playground: () => {
      const [autoVerify, setAutoVerify] = createSignal(true);
      const [untracked, setUntracked] = createSignal(true);
      const [mixed, setMixed] = createSignal(false);
      return (
        <div class="flex flex-col gap-2">
          <Switch label="Auto-verify after edits" checked={autoVerify()} onChange={setAutoVerify} />
          <Checkbox label="Include untracked files" checked={untracked()} onChange={setUntracked} />
          <Checkbox
            label="Indeterminate selection"
            checked={mixed()}
            indeterminate={!mixed()}
            onChange={setMixed}
          />
        </div>
      );
    },
  },
  {
    id: 'segmented-control',
    name: 'SegmentedControl',
    section: 'forms',
    status: 'canonical',
    summary:
      '32px pill track (28px compact) with spring-animated sliding indicator for 2–5 mutually exclusive modes.',
    importStatement: "import { SegmentedControl } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/SegmentedControl.tsx',
    props: [
      {
        name: 'options',
        type: 'readonly SegmentOption<T>[]',
        description: '{ value, label, disabled? }.',
      },
      {
        name: 'variant',
        type: '"neutral" | "accent"',
        defaultValue: '"neutral"',
        description: 'Indicator fill style.',
      },
      {
        name: 'compact',
        type: 'boolean',
        defaultValue: 'false',
        description: '28px height instead of 32px.',
      },
    ],
    playground: () => {
      const [view, setView] = createSignal<'split' | 'unified' | 'preview'>('split');
      const [variant, setVariant] = createSignal<'neutral' | 'accent'>('neutral');
      return (
        <div class="flex flex-col gap-3">
          <SegmentedControl
            ariaLabel="Diff view mode"
            variant={variant()}
            value={view()}
            onChange={setView}
            options={[
              { value: 'split', label: 'Split' },
              { value: 'unified', label: 'Unified' },
              { value: 'preview', label: 'Preview' },
            ]}
          />
          <SegmentedControl
            ariaLabel="Indicator variant"
            compact
            value={variant()}
            onChange={setVariant}
            options={[
              { value: 'neutral', label: 'neutral' },
              { value: 'accent', label: 'accent' },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'radio-row-list',
    name: 'RadioRowList',
    section: 'forms',
    status: 'canonical',
    summary:
      'Stacked 8px exclusive-choice radio rows with a soft-spring sliding selection highlight, custom animated radio dot, descriptions, and inline disabled reasons.',
    importStatement: "import { RadioRowList } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/RadioRowList.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Accessible radiogroup label.' },
      { name: 'options', type: 'readonly RadioRowOption[]', description: '{ id, label, description?, disabledReason?, disabled? }.' },
      { name: 'value', type: 'string | null', description: 'Controlled selected option ID.' },
      { name: 'disabled', type: 'boolean', defaultValue: 'false', description: 'Disables all rows while keeping reasons visible.' },
      { name: 'onChange', type: '(id: string) => void', description: 'Called when a row is chosen.' },
    ],
    playground: () => {
      const [route, setRoute] = createSignal<string | null>('binary');
      return (
        <RadioRowList
          label="Authentication Route"
          value={route()}
          onChange={setRoute}
          options={[
            {
              id: 'binary',
              label: 'Official Binary',
              description: 'Uses signed local CLI credentials.',
            },
            { id: 'apikey', label: 'Direct API Key', description: 'Bring your own provider key.' },
            {
              id: 'enterprise',
              label: 'SSO Proxy',
              disabledReason: 'Requires enterprise license.',
            },
          ]}
        />
      );
    },
  },
  {
    id: 'detent-slider',
    name: 'DetentSlider',
    section: 'forms',
    status: 'canonical',
    summary:
      'Magnetic effort detent slider with real 24×24 draggable knob, breakaway stretch physics, and effort gradient fills.',
    importStatement: "import { DetentSlider } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/DetentSlider.tsx',
    props: [
      {
        name: 'options',
        type: 'readonly DetentOption[]',
        description: '≥2 steps ({ id, label, tickLabel? }).',
      },
      { name: 'value', type: 'number', description: 'Controlled step index.' },
      {
        name: 'tone',
        type: '"default"|"low"|"medium"|"high"|"xhigh"|"max"',
        defaultValue: '"default"',
        description: 'Effort gradient fill & glow.',
      },
      {
        name: 'sparkles',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Animated shimmer dots along track.',
      },
      {
        name: 'hideTicks',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Hides tick labels beneath track.',
      },
    ],
    playground: () => {
      const [idx, setIdx] = createSignal(2);
      const [sparkles, setSparkles] = createSignal(true);
      const [hideTicks, setHideTicks] = createSignal(false);
      const [disabled, setDisabled] = createSignal(false);

      return (
        <div class="flex flex-col gap-4">
          <div class="rounded-control border border-solid border-border-subtle bg-bg-canvas p-5">
            <DetentSlider
              ariaLabel="Reasoning effort"
              options={EFFORT_OPTIONS}
              value={idx()}
              tone={EFFORT_TONES[idx()] ?? 'default'}
              sparkles={sparkles()}
              hideTicks={hideTicks()}
              disabled={disabled()}
              onChange={setIdx}
            />
          </div>
          <div class="flex flex-wrap items-center gap-4">
            <Switch label="Sparkles" checked={sparkles()} onChange={setSparkles} />
            <Switch label="Hide ticks" checked={hideTicks()} onChange={setHideTicks} />
            <Switch label="Disabled" checked={disabled()} onChange={setDisabled} />
          </div>
        </div>
      );
    },
  },
  {
    id: 'range-slider',
    name: 'RangeSlider',
    section: 'forms',
    status: 'canonical',
    summary: 'Continuous numeric range slider with label and formatted valueText.',
    importStatement: "import { RangeSlider } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/RangeSlider.tsx',
    props: [
      { name: 'value', type: 'number', description: 'Current numeric value.' },
      {
        name: 'min / max / step',
        type: 'number',
        defaultValue: '0 / 100 / 1',
        description: 'Range bounds and step.',
      },
      { name: 'valueText', type: 'string', description: 'Formatted readout beside label.' },
    ],
    playground: () => {
      const [budget, setBudget] = createSignal(65);
      return (
        <RangeSlider
          ariaLabel="Context budget"
          label="Context Budget"
          value={budget()}
          min={10}
          max={100}
          step={5}
          valueText={`${budget()}%`}
          onChange={setBudget}
        />
      );
    },
  },
  {
    id: 'number-stepper',
    name: 'NumberStepper',
    section: 'forms',
    status: 'canonical',
    summary: 'Increment/decrement numeric stepper with unit suffix and optional reset-to-default button.',
    importStatement: "import { NumberStepper } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/NumberStepper.tsx',
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Required accessible label.' },
      { name: 'value', type: 'number', description: 'Controlled numeric value.' },
      { name: 'min / max', type: 'number', description: 'Required lower and upper bounds.' },
      { name: 'step', type: 'number', defaultValue: '1', description: 'Increment step (floored at 1).' },
      { name: 'unit', type: 'string', description: 'Optional trailing unit label (e.g. "workers", "ms").' },
      { name: 'defaultValue', type: 'number', description: 'Shows a reset button whenever value differs from default.' },
      { name: 'onChange', type: '(value: number) => void', description: 'Called on step or reset.' },
    ],
    playground: () => {
      const [workers, setWorkers] = createSignal(6);
      return (
        <NumberStepper
          ariaLabel="Max parallel workers"
          value={workers()}
          min={1}
          max={16}
          defaultValue={6}
          unit="workers"
          onChange={setWorkers}
        />
      );
    },
  },
  {
    id: 'tag-chip-input',
    name: 'TagChipInput',
    section: 'forms',
    status: 'canonical',
    summary: 'Multi-tag 9999px pill chip editor inside a recessed 12px control container with Enter/comma commit and Backspace pop.',
    importStatement: "import { TagChipInput } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/TagChipInput.tsx',
    props: [
      { name: 'tags', type: 'readonly string[]', description: 'Controlled tag list.' },
      { name: 'label', type: 'string', description: 'Optional visible field label.' },
      { name: 'placeholder', type: 'string', defaultValue: '"Add tag..."', description: 'Placeholder shown when empty.' },
      { name: 'maxTags', type: 'number', description: 'Optional maximum tag count.' },
      { name: 'disabled / error', type: 'boolean / string', description: 'Disabled or validation error state.' },
      { name: 'onChange', type: '(nextTags: string[]) => void', description: 'Called on add or remove.' },
    ],
    playground: () => {
      const [tags, setTags] = createSignal<string[]>(['solid-2.0', 'primitives', 'design-system']);
      return <TagChipInput label="Workspace Tags" tags={tags()} onChange={setTags} />;
    },
  },
  {
    id: 'property-group',
    name: 'PropertyGroup & PropertyRow',
    section: 'forms',
    status: 'canonical',
    summary: '14px --ura-radius-floating settings card with hairline-divided label/description/control rows.',
    importStatement: "import { PropertyGroup, PropertyRow } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/form/PropertyRow.tsx',
    props: [
      { name: 'label', type: 'JSX.Element', description: 'Group heading or row label.' },
      { name: 'description', type: 'JSX.Element', description: 'PropertyRow: secondary helper line.' },
      { name: 'layout', type: '"rows" | "grid" / "inline" | "stacked"', defaultValue: '"rows" / "inline"', description: 'Group or row arrangement.' },
      { name: 'bare / inset', type: 'boolean', defaultValue: 'false', description: 'PropertyGroup surface framing options.' },
      { name: 'settingId', type: 'string', description: 'PropertyRow search anchor (data-setting-id).' },
    ],
    playground: () => {
      const [notify, setNotify] = createSignal(true);
      const [compact, setCompact] = createSignal(false);
      return (
        <PropertyGroup label="Workspace Preferences">
          <PropertyRow
            label="Desktop notifications"
            description="Notify when long agent turns finish."
          >
            <Switch ariaLabel="Desktop notifications" checked={notify()} onChange={setNotify} />
          </PropertyRow>
          <PropertyRow
            label="Compact density"
            description="Tighten vertical rhythm in side drawers."
          >
            <Switch ariaLabel="Compact density" checked={compact()} onChange={setCompact} />
          </PropertyRow>
        </PropertyGroup>
      );
    },
  },
  {
    id: 'date-picker',
    name: 'DatePicker',
    section: 'forms',
    status: 'canonical',
    summary:
      '12px rounded-control trigger opening a frosted GlassPopover ISO calendar grid (YYYY-MM-DD).',
    importStatement: "import { DatePicker } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/DatePicker.tsx',
    props: [
      { name: 'value', type: 'string', description: 'Controlled ISO date string (YYYY-MM-DD).' },
      { name: 'onChange', type: '(value: string) => void', description: 'Called when a date is picked.' },
      { name: 'placeholder / ariaLabel', type: 'string', description: 'Empty placeholder and accessible label.' },
      { name: 'disabled', type: 'boolean', defaultValue: 'false', description: 'Disables the trigger.' },
    ],
    playground: () => {
      const [date, setDate] = createSignal('2026-12-12');
      return (
        <div class="flex flex-col gap-2 max-w-xs">
          <DatePicker ariaLabel="Release date" value={date()} onChange={setDate} />
          <span class="text-caption font-code text-fg-muted">Selected: {date()}</span>
        </div>
      );
    },
  },
  {
    id: 'color-picker',
    name: 'ColorPicker',
    section: 'forms',
    status: 'canonical',
    summary:
      '12px rounded-control trigger opening a frosted GlassPopover HSV + hex (#RRGGBB) picker with preset swatches.',
    importStatement: "import { ColorPicker } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/ColorPicker.tsx',
    props: [
      { name: 'value', type: 'string', description: 'Controlled hex colour (#RRGGBB).' },
      { name: 'onChange', type: '(hex: string) => void', description: 'Called on swatch, saturation, hue, or hex input change.' },
      { name: 'ariaLabel / disabled', type: 'string / boolean', description: 'Accessible label and disabled state.' },
    ],
    playground: () => {
      const [hex, setHex] = createSignal('#e5a31a');
      return (
        <div class="flex flex-col gap-2 max-w-xs">
          <ColorPicker ariaLabel="Accent colour" value={hex()} onChange={setHex} />
          <span class="text-caption font-code text-fg-muted">Hex: {hex()}</span>
        </div>
      );
    },
  },
  {
    id: 'inline-attachment-bar',
    name: 'InlineAttachmentBar',
    section: 'forms',
    status: 'canonical',
    summary:
      'Compact attachment chip tray with file picker trigger and removable attachment pills for forms and GenUI response bars.',
    importStatement: "import { InlineAttachmentBar } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/InlineAttachmentBar.tsx',
    props: [
      { name: 'attachments', type: 'readonly InlineAttachmentItem[]', description: 'Current attached files ({ id, name, mimeType, sizeBytes, dataUrl? }).' },
      { name: 'onAdd / onRemove', type: 'function', description: 'Callbacks to append or remove attachments.' },
      { name: 'maxAttachments', type: 'number', description: 'Optional upper cap on attached files.' },
    ],
    playground: () => {
      const [files, setFiles] = createSignal<
        Array<{ id: string; name: string; mimeType: string; sizeBytes: number; dataUrl?: string }>
      >([
        { id: 'f1', name: 'design-spec.md', mimeType: 'text/markdown', sizeBytes: 4820 },
        { id: 'f2', name: 'screenshot.png', mimeType: 'image/png', sizeBytes: 128400 },
      ]);
      return (
        <InlineAttachmentBar
          attachments={files()}
          onAdd={(added) => setFiles((prev) => [...prev, ...added])}
          onRemove={(id) => setFiles((prev) => prev.filter((f) => f.id !== id))}
        />
      );
    },
  },
  {
    id: 'sticky-save-bar',
    name: 'StickySaveBar & StickyActionBar',
    section: 'forms',
    status: 'canonical',
    summary:
      'Floating dirty-state action bar with Discard and Save buttons that slides in when settings or forms have unsaved changes.',
    importStatement: "import { StickySaveBar, StickyActionBar } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/form/StickySaveBar.tsx',
    props: [
      { name: 'visible', type: 'boolean', description: 'Controls animated reveal of the bar.' },
      { name: 'label', type: 'string', description: 'Status message (e.g. "Unsaved changes").' },
      { name: 'discardLabel / saveLabel', type: 'string', description: 'Button labels.' },
      { name: 'onDiscard / onSave', type: '() => void', description: 'Discard and Save handlers.' },
    ],
    playground: () => {
      const [dirty, setDirty] = createSignal(true);
      return (
        <div class="flex flex-col gap-3">
          <Switch label="Unsaved changes" checked={dirty()} onChange={setDirty} />
          <StickySaveBar
            visible={dirty()}
            label="You have unsaved changes"
            discardLabel="Discard"
            saveLabel="Save changes"
            onDiscard={() => {
              setDirty(false);
              toast.info('Discarded changes');
            }}
            onSave={() => {
              setDirty(false);
              toast.success('Saved changes');
            }}
          />
        </div>
      );
    },
  },
  {
    id: 'reorder-list',
    name: 'ReorderList',
    section: 'forms',
    status: 'canonical',
    summary:
      'Domain-free drag-and-drop & keyboard reorderable list with FLIP sibling glides and accessible up/down move buttons.',
    importStatement: "import { ReorderList } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/reorder/ReorderList.tsx',
    props: [
      { name: 'items', type: 'readonly T[]', description: 'Ordered items array.' },
      { name: 'getId', type: '(item: T) => string', description: 'Stable key extractor.' },
      { name: 'onReorder', type: '(nextIds, movedId, from, to) => void', description: 'Called when order changes via drag, arrow keys, or buttons.' },
      { name: 'renderItem', type: '(item, ctx) => JSX.Element', description: 'Row content renderer.' },
    ],
    playground: () => {
      const [items, setItems] = createSignal([
        { id: 'claude', label: 'Claude Opus 4.6', detail: 'Primary' },
        { id: 'gemini', label: 'Gemini 4 Neon', detail: 'Fast' },
        { id: 'deepseek', label: 'DeepSeek V4.1 Flash', detail: 'Explore' },
      ]);
      return (
        <ReorderList
          ariaLabel="Model priority"
          dragHandleLabel={(item) => `Drag to reorder ${item.label}`}
          items={items()}
          getId={(item) => item.id}
          onReorder={(nextIds) => {
            const byId = new Map(items().map((i) => [i.id, i]));
            setItems(nextIds.map((id) => byId.get(id)!).filter(Boolean));
          }}
          renderItem={(item) => (
            <div class="flex items-center justify-between gap-2 w-full">
              <span class="text-caption font-label text-fg-primary">{item.label}</span>
              <span class="text-caption font-code text-fg-muted">{item.detail}</span>
            </div>
          )}
        />
      );
    },
  },
];
