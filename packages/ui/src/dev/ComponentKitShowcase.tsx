import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show } from 'solid-js';
import {
  Button,
  type ButtonSize,
  type ButtonVariant,
  Collapse,
  CollapsibleCard,
  DetentSlider,
  ErrorBoundaryCard,
  GlassMenu,
  GlassPopover,
  GlassToastHost,
  IconButton,
  Input,
  ModalShell,
  PaneTabBar,
  PillButton,
  Presence,
  RangeSlider,
  SegmentedControl,
  Select,
  SmartScrollArea,
  SplitMenuButton,
  Switch,
  TagChipInput,
  toast,
} from '../primitives';
import {
  ChevronRight,
  Moon,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
} from '../primitives/icon';

const BUTTON_VARIANTS: readonly ButtonVariant[] = ['primary', 'secondary', 'ghost', 'destructive'];
const BUTTON_SIZES: readonly ButtonSize[] = ['xs', 'sm', 'md', 'lg'];

const EFFORT_OPTIONS = [
  { id: 'default', label: 'Default', tickLabel: 'def' },
  { id: 'low', label: 'Low', tickLabel: 'low' },
  { id: 'medium', label: 'Medium', tickLabel: 'med' },
  { id: 'high', label: 'High', tickLabel: 'high' },
  { id: 'xhigh', label: 'XHigh', tickLabel: 'xhigh' },
  { id: 'max', label: 'Max', tickLabel: 'max' },
] as const;

const SELECT_OPTIONS = [
  { value: 'build', label: 'Builder', detail: 'Edits files and runs checks' },
  { value: 'plan', label: 'Planner', detail: 'Read-only spec and plan' },
  { value: 'review', label: 'Reviewer', detail: 'Audit diffs and tests' },
] as const;

/**
 * Interactive dev-only fixture (`?dev=kit` / `usagii://fixture/component-kit`) rendering every premade
 * primitive from `packages/ui/src/primitives/index.ts` across variants, sizes, states, and Usagi Light/Dark modes.
 */
export function ComponentKitShowcase(): JSX.Element {
  const initialMode = (): 'light' | 'dark' => {
    if (typeof document === 'undefined') return 'dark';
    return document.documentElement.getAttribute('data-mode') === 'light' ? 'light' : 'dark';
  };

  const [mode, setMode] = createSignal<'light' | 'dark'>(initialMode());
  const [effort, setEffort] = createSignal(3);
  const [rangeVal, setRangeVal] = createSignal(64);
  const [segment, setSegment] = createSignal('all');
  const [inputVal, setInputVal] = createSignal('usagii');
  const [selectVal, setSelectVal] = createSignal<'build' | 'plan' | 'review'>('build');
  const [switchOn, setSwitchOn] = createSignal(true);
  const [tags, setTags] = createSignal<readonly string[]>(['solid-js', 'tailwind-v4', 'cn']);
  const [popoverOpen, setPopoverOpen] = createSignal(false);
  const [modalOpen, setModalOpen] = createSignal(false);
  const [collapseOpen, setCollapseOpen] = createSignal(true);
  const [presenceVisible, setPresenceVisible] = createSignal(true);
  const [activeTab, setActiveTab] = createSignal('t1');
  const [tabs, setTabs] = createSignal([
    {
      id: 't1',
      kind: 'terminal',
      label: 'PowerShell',
      icon: () => <Terminal class="w-3.5 h-3.5" />,
    },
    { id: 't2', kind: 'preview', label: 'Preview', icon: () => <Sparkles class="w-3.5 h-3.5" /> },
  ]);

  let popoverTriggerEl: HTMLButtonElement | undefined;

  createEffect(mode, (currentMode) => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-mode', currentMode);
    }
  });

  return (
    <div
      data-component-kit-showcase="true"
      data-mode={mode()}
      class="w-full h-full flex flex-col bg-bg-surface text-fg-primary font-ui overflow-hidden"
    >
      <header class="h-control-height px-4 ura-divider-b flex items-center justify-between gap-4 shrink-0 bg-bg-canvas">
        <div class="flex items-center gap-2 min-w-0">
          <Sparkles class="w-4 h-4 text-accent-fg shrink-0" aria-hidden="true" />
          <span class="text-body font-heading leading-none truncate">@usagii/ui Component Kit</span>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <SegmentedControl
            ariaLabel="Theme mode"
            value={mode()}
            onChange={(next) => setMode(next === 'light' ? 'light' : 'dark')}
            options={[
              {
                value: 'light',
                label: (
                  <span class="inline-flex items-center gap-1.5 leading-none">
                    <Sun class="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Usagi Light</span>
                  </span>
                ),
              },
              {
                value: 'dark',
                label: (
                  <span class="inline-flex items-center gap-1.5 leading-none">
                    <Moon class="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Usagi Dark</span>
                  </span>
                ),
              },
            ]}
          />
        </div>
      </header>

      <SmartScrollArea ariaLabel="Component kit sections" class="flex-1 min-h-0">
        <div class="max-w-message-max mx-auto p-6 flex flex-col gap-6">
          {/* 1. Buttons & Optical Balance */}
          <section class="p-4 rounded-panel border border-solid border-border-subtle bg-bg-canvas flex flex-col gap-4">
            <h2 class="m-0 text-body font-heading text-fg-primary">
              Buttons, PillButtons, IconButtons &amp; Optical Balance
            </h2>
            <div class="flex flex-wrap items-center gap-3">
              <For each={BUTTON_VARIANTS}>
                {(variant) => (
                  <Button variant={variant} onClick={() => toast.info(`Clicked ${variant}`)}>
                    {variant}
                  </Button>
                )}
              </For>
              <Button variant="primary" loading loadingLabel="Saving...">
                Loading
              </Button>
              <Button variant="secondary" disabled>
                Disabled
              </Button>
              <Button variant="secondary" ariaPressed>
                Active
              </Button>
            </div>

            <div class="flex flex-wrap items-center gap-3">
              <For each={BUTTON_SIZES}>
                {(size) => (
                  <PillButton
                    size={size}
                    variant="secondary"
                    leadingIcon={<Plus class="w-3.5 h-3.5" />}
                  >
                    Size {size.toUpperCase()}
                  </PillButton>
                )}
              </For>
              <PillButton
                size="md"
                variant="primary"
                trailingIcon={<ChevronRight class="w-3.5 h-3.5" />}
              >
                Continue
              </PillButton>
              <IconButton
                ariaLabel="Permissions shield"
                variant="secondary"
                size="sm"
                icon={<ShieldCheck class="w-4 h-4" />}
              />
              <IconButton
                ariaLabel="Settings"
                variant="ghost"
                size="md"
                active
                icon={<Settings class="w-4 h-4" />}
              />
              <SplitMenuButton
                label="New terminal"
                menuLabel="Choose profile"
                icon={() => <Terminal class="w-4 h-4" />}
                onClick={() => toast.success('Spawned default terminal')}
                items={[
                  { id: 'pwsh', label: 'PowerShell', isDefault: true },
                  { id: 'bash', label: 'Git Bash' },
                ]}
                onSelect={(id) => toast.info(`Selected profile: ${id}`)}
              />
            </div>
          </section>

          {/* 2. Form & Interactive Controls */}
          <section class="p-4 rounded-panel border border-solid border-border-subtle bg-bg-canvas flex flex-col gap-4">
            <h2 class="m-0 text-body font-heading text-fg-primary">Form &amp; Range Controls</h2>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Input
                label="Workspace name"
                value={inputVal()}
                onInput={setInputVal}
                placeholder="Enter name..."
                clearable
              />
              <Select
                label="Agent preset"
                value={selectVal()}
                options={SELECT_OPTIONS}
                onChange={(next) => setSelectVal(next)}
              />
              <TagChipInput
                label="Allowed skills"
                tags={tags()}
                onChange={setTags}
                placeholder="Type and press Enter..."
              />
              <div class="flex flex-col gap-3">
                <Switch label="Smooth spring motion" checked={switchOn()} onChange={setSwitchOn} />
                <SegmentedControl
                  ariaLabel="Filter scope"
                  value={segment()}
                  onChange={setSegment}
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'open', label: 'Open' },
                    { value: 'merged', label: 'Merged' },
                  ]}
                />
              </div>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
              <DetentSlider
                ariaLabel="Reasoning effort"
                options={EFFORT_OPTIONS}
                value={effort()}
                onChange={setEffort}
              />
              <RangeSlider
                ariaLabel="Preview zoom"
                label="Preview zoom"
                valueText={`${rangeVal()}%`}
                min={25}
                max={200}
                step={1}
                value={rangeVal()}
                onChange={setRangeVal}
              />
            </div>
          </section>

          {/* 3. Overlays & Feedback */}
          <section class="p-4 rounded-panel border border-solid border-border-subtle bg-bg-canvas flex flex-col gap-4">
            <h2 class="m-0 text-body font-heading text-fg-primary">Overlays &amp; Feedback</h2>
            <div class="flex flex-wrap items-center gap-3">
              <PillButton
                ref={(el) => {
                  popoverTriggerEl = el;
                }}
                variant="secondary"
                onClick={() => setPopoverOpen((prev) => !prev)}
              >
                Toggle GlassPopover
              </PillButton>
              <GlassPopover
                open={popoverOpen()}
                onClose={() => setPopoverOpen(false)}
                ariaLabel="Sample popover"
                anchorEl={() => popoverTriggerEl}
                originBloom
                shadow
                class="p-3 flex flex-col gap-2"
              >
                <span class="text-body font-heading text-fg-primary">Static Glass Surface</span>
                <span class="text-caption text-fg-muted">
                  Blur capped at 24px, origin-blooming from trigger.
                </span>
              </GlassPopover>

              <GlassMenu
                label="Actions menu"
                items={[
                  {
                    id: 'search',
                    label: (
                      <span class="inline-flex items-center gap-1.5 leading-none">
                        <Search class="w-4 h-4" aria-hidden="true" />
                        <span>Quick search</span>
                      </span>
                    ),
                    shortcut: 'Ctrl+K',
                    onSelect: () => toast.info('Opened quick search'),
                  },
                  {
                    id: 'settings',
                    label: (
                      <span class="inline-flex items-center gap-1.5 leading-none">
                        <Settings class="w-4 h-4" aria-hidden="true" />
                        <span>Open settings</span>
                      </span>
                    ),
                    onSelect: () => toast.success('Settings ready'),
                  },
                ]}
              />

              <PillButton variant="secondary" onClick={() => setModalOpen(true)}>
                Open ModalShell
              </PillButton>
              <PillButton variant="ghost" onClick={() => toast.success('Saved configuration')}>
                Toast Success
              </PillButton>
              <PillButton variant="ghost" onClick={() => toast.warning('Unsaved changes')}>
                Toast Warning
              </PillButton>
              <PillButton
                variant="destructive"
                onClick={() => toast.error('Connection interrupted')}
              >
                Toast Error
              </PillButton>
            </div>
          </section>

          {/* 4. Stream Containers, Tabs & Motion */}
          <section class="p-4 rounded-panel border border-solid border-border-subtle bg-bg-canvas flex flex-col gap-4">
            <h2 class="m-0 text-body font-heading text-fg-primary">
              Containers, PaneTabBar &amp; Motion
            </h2>
            <div class="rounded-control border border-solid border-border-subtle overflow-hidden">
              <PaneTabBar
                ariaLabel="Demo tabs"
                tabs={tabs()}
                activeTabId={activeTab()}
                spawnEntries={[
                  {
                    kind: 'terminal',
                    label: 'Terminal',
                    icon: () => <Terminal class="w-3.5 h-3.5" />,
                  },
                  {
                    kind: 'preview',
                    label: 'Preview',
                    icon: () => <Sparkles class="w-3.5 h-3.5" />,
                  },
                ]}
                onSelectTab={setActiveTab}
                onCloseTab={(id) => setTabs((prev) => prev.filter((t) => t.id !== id))}
                onSpawn={(kind) => {
                  const id = `t-${Date.now()}`;
                  setTabs((prev) => [
                    ...prev,
                    {
                      id,
                      kind,
                      label: kind === 'terminal' ? 'Terminal' : 'Preview',
                      icon: () =>
                        kind === 'terminal' ? (
                          <Terminal class="w-3.5 h-3.5" />
                        ) : (
                          <Sparkles class="w-3.5 h-3.5" />
                        ),
                    },
                  ]);
                  setActiveTab(id);
                }}
              />
            </div>

            <CollapsibleCard title="CollapsibleCard (isolated glass & 0fr->1fr)" defaultOpen>
              <p class="m-0 text-body text-fg-secondary">
                Smooth accordion motion without mutating blur layers directly.
              </p>
            </CollapsibleCard>

            <div class="flex items-center gap-2">
              <PillButton size="sm" onClick={() => setCollapseOpen((prev) => !prev)}>
                Toggle Collapse
              </PillButton>
              <PillButton size="sm" onClick={() => setPresenceVisible((prev) => !prev)}>
                Toggle Presence
              </PillButton>
            </div>
            <Collapse open={collapseOpen()}>
              <div class="p-3 rounded-control border border-solid border-border-subtle bg-bg-subtle text-caption text-fg-secondary">
                Animated via shared Collapse primitive.
              </div>
            </Collapse>
            <Presence when={presenceVisible()}>
              <div class="p-3 rounded-control border border-solid border-border-subtle bg-bg-subtle text-caption text-fg-secondary">
                Animated via shared Presence primitive.
              </div>
            </Presence>

            <ErrorBoundaryCard title="Sample boundary">
              <div class="p-2 text-caption text-fg-muted">
                ErrorBoundaryCard renders children cleanly when healthy.
              </div>
            </ErrorBoundaryCard>
          </section>
        </div>
      </SmartScrollArea>

      <Show when={modalOpen()}>
        <ModalShell
          open={modalOpen()}
          title="Sample ModalShell"
          onClose={() => setModalOpen(false)}
          footer={
            <div class="flex items-center justify-end gap-2">
              <Button variant="ghost" onClick={() => setModalOpen(false)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => setModalOpen(false)}>
                Confirm
              </Button>
            </div>
          }
        >
          <p class="m-0 text-body text-fg-secondary">
            ModalShell manages backdrop blur, focus trap, Escape dismissal, and WebView2
            coordination.
          </p>
        </ModalShell>
      </Show>

      <GlassToastHost />
    </div>
  );
}
