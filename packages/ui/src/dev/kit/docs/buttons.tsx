import { createSignal } from 'solid-js';
import {
  Button,
  type ButtonRadius,
  type ButtonSize,
  type ButtonVariant,
  ChromeIconButton,
  DashedAddButton,
  HoldToConfirmButton,
  IconButton,
  PillButton,
  SegmentedControl,
  SplitMenuButton,
  Switch,
  toast,
} from '../../../primitives';
import { Plus, Sparkles, Star, Terminal, Trash2 } from '../../../primitives/icon';
import type { ComponentDocEntry } from '../types';

export const buttonDocs: readonly ComponentDocEntry[] = [
  {
    id: 'button',
    name: 'Button',
    section: 'buttons',
    status: 'canonical',
    summary:
      'Primary action button with 4 borderless/tonal variants, 4 heights (24/28/32/38px), pill/row radii, spring rebound, and kinetic click ring ripple.',
    importStatement: "import { Button, PillButton } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/Button.tsx',
    props: [
      {
        name: 'variant',
        type: '"primary" | "secondary" | "ghost" | "destructive"',
        defaultValue: '"secondary"',
        description: 'Visual emphasis (note: defaults to secondary).',
      },
      {
        name: 'size',
        type: '"xs" | "sm" | "md" | "lg"',
        defaultValue: '"md"',
        description: 'Heights: 24px / 28px / 32px / 38px.',
      },
      {
        name: 'radius',
        type: '"pill" | "row"',
        defaultValue: '"pill"',
        description: '9999px pill vs 8px stacked row.',
      },
      {
        name: 'loading',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Shows spinner and disables clicks.',
      },
      {
        name: 'disabled',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Disables interaction.',
      },
    ],
    guidelines: {
      doUse: [
        'Import Button from ../primitives rather than ../components/primitives/Button.',
        'Use pill radius for standalone buttons and row radius only inside stacked lists.',
      ],
      avoid: [
        'Never override Button surface colors or padding via class (enforced by shadcn/no-restyle).',
        'Avoid instant-click destructive buttons for irreversible actions — use HoldToConfirmButton.',
      ],
    },
    playground: () => {
      const [variant, setVariant] = createSignal<ButtonVariant>('primary');
      const [size, setSize] = createSignal<ButtonSize>('md');
      const [radius, setRadius] = createSignal<ButtonRadius>('pill');
      const [loading, setLoading] = createSignal(false);
      const [disabled, setDisabled] = createSignal(false);

      return (
        <div class="flex flex-col gap-4">
          <div class="flex items-center justify-center rounded-control border border-solid border-border-subtle bg-bg-canvas p-6">
            <Button
              variant={variant()}
              size={size()}
              radius={radius()}
              loading={loading()}
              loadingLabel="Working"
              disabled={disabled()}
              leadingIcon={<Sparkles class="w-3.5 h-3.5" />}
              onClick={() => toast.info(`Clicked ${variant()} (${size()})`)}
            >
              Run Action
            </Button>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <SegmentedControl
              ariaLabel="Button variant"
              compact
              value={variant()}
              onChange={setVariant}
              options={[
                { value: 'primary', label: 'primary' },
                { value: 'secondary', label: 'secondary' },
                { value: 'ghost', label: 'ghost' },
                { value: 'destructive', label: 'destructive' },
              ]}
            />
            <SegmentedControl
              ariaLabel="Button size"
              compact
              value={size()}
              onChange={setSize}
              options={[
                { value: 'xs', label: 'xs' },
                { value: 'sm', label: 'sm' },
                { value: 'md', label: 'md' },
                { value: 'lg', label: 'lg' },
              ]}
            />
            <SegmentedControl
              ariaLabel="Button radius"
              compact
              value={radius()}
              onChange={setRadius}
              options={[
                { value: 'pill', label: 'pill' },
                { value: 'row', label: 'row' },
              ]}
            />
            <Switch label="Loading" checked={loading()} onChange={setLoading} />
            <Switch label="Disabled" checked={disabled()} onChange={setDisabled} />
          </div>
        </div>
      );
    },
    examples: [
      {
        title: 'All Variants & PillButton',
        render: () => (
          <div class="flex flex-wrap items-center gap-2">
            <Button variant="primary">Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive">Destructive</Button>
            <PillButton variant="secondary" leadingIcon={<Star class="w-3.5 h-3.5" />}>
              PillButton
            </PillButton>
          </div>
        ),
      },
    ],
  },
  {
    id: 'icon-button',
    name: 'IconButton',
    section: 'buttons',
    status: 'canonical',
    summary:
      'Circular/square icon-only action button (24/28/32/38px, 50% icon proportion, optical centroid centering) with mandatory ariaLabel.',
    importStatement: "import { IconButton } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/IconButton.tsx',
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Required accessible label.' },
      { name: 'icon', type: 'JSX.Element', description: 'Hugeicons glyph (auto-centered via optical centroid).' },
      { name: 'variant', type: '"primary" | "secondary" | "ghost" | "destructive"', defaultValue: '"ghost"', description: 'Visual emphasis.' },
      { name: 'size', type: '"xs" | "sm" | "md" | "lg"', defaultValue: '"md"', description: 'Square dimensions: 24 / 28 / 32 / 38px.' },
      { name: 'radius', type: '"pill" | "row"', defaultValue: '"pill"', description: 'Circular pill vs 8px squircle.' },
      { name: 'active', type: 'boolean', defaultValue: 'false', description: 'Sets aria-pressed toggle state.' },
    ],
    playground: () => {
      const [size, setSize] = createSignal<ButtonSize>('md');
      const [radius, setRadius] = createSignal<ButtonRadius>('pill');
      return (
        <div class="flex flex-col gap-4">
          <div class="flex flex-wrap items-center justify-center gap-3 rounded-control border border-solid border-border-subtle bg-bg-canvas p-5">
            <IconButton ariaLabel="Ghost star" icon={<Star />} variant="ghost" size={size()} radius={radius()} />
            <IconButton ariaLabel="Secondary star" icon={<Star />} variant="secondary" size={size()} radius={radius()} />
            <IconButton ariaLabel="Primary star" icon={<Star />} variant="primary" size={size()} radius={radius()} />
            <IconButton ariaLabel="Destructive trash" icon={<Trash2 />} variant="destructive" size={size()} radius={radius()} />
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <SegmentedControl
              ariaLabel="IconButton size"
              compact
              value={size()}
              onChange={setSize}
              options={[
                { value: 'xs', label: 'xs 24' },
                { value: 'sm', label: 'sm 28' },
                { value: 'md', label: 'md 32' },
                { value: 'lg', label: 'lg 38' },
              ]}
            />
            <SegmentedControl
              ariaLabel="IconButton radius"
              compact
              value={radius()}
              onChange={setRadius}
              options={[
                { value: 'pill', label: 'pill' },
                { value: 'row', label: 'row' },
              ]}
            />
          </div>
        </div>
      );
    },
  },
  {
    id: 'chrome-icon-button',
    name: 'ChromeIconButton',
    section: 'buttons',
    status: 'canonical',
    summary:
      'Shell/chrome icon button for ActivityRail, sidebar navigation, and pane toolbars with pressed & quietPressed toggle states.',
    importStatement: "import { ChromeIconButton } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/ChromeIconButton.tsx',
    props: [
      { name: 'ariaLabel', type: 'string', description: 'Required accessible label.' },
      { name: 'icon', type: '() => JSX.Element', description: 'Hugeicons glyph factory.' },
      { name: 'variant', type: '"rail" | "nav" | "toolbar"', description: 'Chrome surface role (toolbar defaults to sm 28px; rail/nav to md 32px).' },
      { name: 'pressed', type: 'boolean', defaultValue: 'false', description: 'Sets aria-pressed selected state.' },
      { name: 'quietPressed', type: 'boolean', defaultValue: 'false', description: 'Keeps aria-pressed without persistent background fill.' },
      { name: 'shortcut', type: 'string', description: 'Optional keyboard shortcut hint shown in tooltip.' },
    ],
    playground: () => {
      const [pressed, setPressed] = createSignal(true);
      const [quiet, setQuiet] = createSignal(false);
      return (
        <div class="flex flex-col gap-4">
          <div class="flex flex-wrap items-center justify-center gap-4 rounded-control border border-solid border-border-subtle bg-bg-canvas p-5">
            <ChromeIconButton
              ariaLabel="Toolbar terminal"
              variant="toolbar"
              pressed={pressed()}
              quietPressed={quiet()}
              onClick={() => setPressed((v) => !v)}
              icon={() => <Terminal class="w-4 h-4" />}
            />
            <ChromeIconButton
              ariaLabel="Nav button"
              variant="nav"
              pressed={pressed()}
              quietPressed={quiet()}
              onClick={() => setPressed((v) => !v)}
              icon={() => <Star class="w-4 h-4" />}
            />
            <ChromeIconButton
              ariaLabel="Rail button"
              variant="rail"
              pressed={pressed()}
              quietPressed={quiet()}
              onClick={() => setPressed((v) => !v)}
              icon={() => <Sparkles class="w-4 h-4" />}
            />
          </div>
          <div class="flex flex-wrap items-center gap-4">
            <Switch label="Pressed" checked={pressed()} onChange={setPressed} />
            <Switch label="Quiet pressed" checked={quiet()} onChange={setQuiet} />
          </div>
        </div>
      );
    },
  },
  {
    id: 'hold-to-confirm',
    name: 'HoldToConfirmButton',
    section: 'buttons',
    status: 'canonical',
    summary:
      'Tactile press-and-hold confirmation button (1150ms default) for destructive or irreversible actions.',
    importStatement: "import { HoldToConfirmButton } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/HoldToConfirmButton.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Idle button label.' },
      {
        name: 'holdingLabel',
        type: 'string',
        defaultValue: 'label',
        description: 'Label shown while filling.',
      },
      {
        name: 'durationMs',
        type: 'number',
        defaultValue: '1150',
        description: 'Hold duration in milliseconds.',
      },
      {
        name: 'variant',
        type: '"destructive" | "secondary"',
        defaultValue: '"destructive"',
        description: 'Tone of the hold fill.',
      },
      {
        name: 'onConfirm',
        type: '() => void | boolean | Promise<...>',
        description: 'Invoked once hold completes.',
      },
    ],
    playground: () => (
      <div class="flex items-center gap-3">
        <HoldToConfirmButton
          label="Hold to Delete Workspace"
          holdingLabel="Keep holding…"
          confirmedLabel="Deleted"
          icon={<Trash2 class="w-3.5 h-3.5" />}
          resetAfterMs={1400}
          onConfirm={() => {
            toast.warning('HoldToConfirmButton confirmed');
          }}
        />
      </div>
    ),
  },
  {
    id: 'dashed-add-button',
    name: 'DashedAddButton',
    section: 'buttons',
    status: 'canonical',
    summary: 'Dashed add-slot button for creating new items (subagents, endpoints, rules).',
    importStatement: "import { DashedAddButton } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/DashedAddButton.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Action label.' },
      {
        name: 'empty',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Expands into an empty-state callout card.',
      },
      { name: 'onClick', type: '() => void', description: 'Click handler.' },
    ],
    playground: () => (
      <DashedAddButton
        label="Add Custom Provider"
        icon={<Plus class="w-4 h-4" />}
        onClick={() => toast.info('Add Custom Provider')}
      />
    ),
  },
  {
    id: 'split-menu-button',
    name: 'SplitMenuButton',
    section: 'buttons',
    status: 'canonical',
    summary: 'Primary action button fused with a GlassMenu chevron selector.',
    importStatement: "import { SplitMenuButton } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/SplitMenuButton.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Primary button label.' },
      {
        name: 'items',
        type: 'readonly SplitMenuItem[]',
        description: 'Dropdown options (hides chevron if empty).',
      },
      { name: 'onClick', type: '() => void', description: 'Primary button click.' },
      { name: 'onSelect', type: '(id: string) => void', description: 'Dropdown item selection.' },
    ],
    playground: () => (
      <div class="flex flex-wrap items-center gap-3">
        <SplitMenuButton
          label="Run Verify"
          textLabel="Run Verify"
          icon={() => <Terminal class="w-3.5 h-3.5" />}
          menuLabel="Verify targets"
          onClick={() => toast.info('Running verify:changed')}
          onSelect={(id) => toast.info(`Selected ${id}`)}
          items={[
            { id: 'changed', label: 'verify:changed', isDefault: true },
            { id: 'all', label: 'verify (full gate)' },
          ]}
        />
        <SplitMenuButton
          label="New Terminal"
          icon={() => <Terminal class="w-3.5 h-3.5" />}
          menuLabel="Terminal profiles"
          onClick={() => toast.info('New PowerShell terminal')}
          onSelect={(id) => toast.info(`Switched profile: ${id}`)}
          items={[
            { id: 'pwsh', label: 'PowerShell', isDefault: true },
            { id: 'wsl', label: 'WSL Ubuntu' },
          ]}
        />
      </div>
    ),
  },
];
