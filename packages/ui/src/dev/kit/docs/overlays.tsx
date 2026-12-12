import { createSignal, Show } from 'solid-js';
import {
  Button,
  ErrorBoundaryCard,
  GlassMenu,
  GlassPopover,
  InlineAlert,
  ModalShell,
  SegmentedControl,
  Tooltip,
  toast,
} from '../../../primitives';
import type { ComponentDocEntry } from '../types';

export const overlayDocs: readonly ComponentDocEntry[] = [
  {
    id: 'glass-popover',
    name: 'GlassPopover',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Frosted 14px glass popover (blur 24px) with origin bloom (0.78 → 1) and WebView2 SetWindowRgn cutout registration.',
    importStatement: "import { GlassPopover } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/overlay/GlassPopover.tsx',
    props: [
      { name: 'open', type: 'boolean', description: 'Controlled visibility.' },
      {
        name: 'anchorEl',
        type: '() => HTMLElement | undefined',
        description: 'Trigger element accessor.',
      },
      {
        name: 'placement',
        type: '"down" | "up" | "left"',
        defaultValue: '"down"',
        description: 'Popover side.',
      },
      {
        name: 'align',
        type: '"start" | "end"',
        defaultValue: '"start"',
        description: 'Cross-axis alignment.',
      },
      {
        name: 'originBloom',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Enables 385ms/225ms scale(0.78) bloom.',
      },
    ],
    playground: () => {
      const [open, setOpen] = createSignal(false);
      const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
      return (
        <div class="relative inline-flex">
          <Button
            ref={(el) => setAnchor(el)}
            variant="secondary"
            ariaHasPopup="dialog"
            ariaExpanded={open()}
            onClick={() => setOpen((v) => !v)}
          >
            Toggle GlassPopover
          </Button>
          <GlassPopover
            open={open()}
            anchorEl={() => anchor() ?? undefined}
            placement="down"
            align="start"
            originBloom
            shadow
            onClose={() => setOpen(false)}
            class="p-3 flex flex-col gap-2"
          >
            <span class="text-caption font-label text-fg-primary">Origin-Blooming Popover</span>
            <span class="text-caption text-fg-muted">
              Registers WebView2 cutouts automatically so native browser views never clip over it.
            </span>
            <Button size="sm" variant="primary" onClick={() => setOpen(false)}>
              Close
            </Button>
          </GlassPopover>
        </div>
      );
    },
  },
  {
    id: 'glass-menu',
    name: 'GlassMenu',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Canonical dropdown action menu wrapping components/primitives/Menu with frosted glass styling and danger rows.',
    importStatement: "import { GlassMenu } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/overlay/GlassMenu.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Trigger label.' },
      {
        name: 'items',
        type: 'readonly GlassMenuItem[]',
        description: '{ id, label, shortcut?, danger?, disabled?, onSelect? }.',
      },
      {
        name: 'align',
        type: '"start" | "end"',
        defaultValue: '"start"',
        description: 'Menu horizontal alignment.',
      },
    ],
    playground: () => (
      <GlassMenu
        label="Pane Actions"
        align="start"
        items={[
          {
            id: 'split',
            label: 'Split Right',
            shortcut: 'Ctrl+\\',
            onSelect: () => toast.info('Split Right'),
          },
          { id: 'copy', label: 'Copy Path', onSelect: () => toast.success('Copied path') },
          {
            id: 'close',
            label: 'Close Pane',
            danger: true,
            onSelect: () => toast.warning('Closed pane'),
          },
        ]}
      />
    ),
  },
  {
    id: 'modal-shell',
    name: 'ModalShell',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Canonical modal frame hosted by ModalHost, which automatically parks native WebView2 panes under the backdrop.',
    importStatement: "import { ModalShell } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/modal/ModalShell.tsx',
    props: [
      { name: 'open', type: 'boolean', description: 'Controls modal visibility.' },
      { name: 'title', type: 'string', description: 'Dialog heading.' },
      {
        name: 'size',
        type: '"sm" | "md" | "lg" | "xl" | "palette"',
        defaultValue: '"md"',
        description: 'Frame width preset.',
      },
      {
        name: 'layout',
        type: '"default" | "split"',
        defaultValue: '"default"',
        description: 'Split layout for Settings Hub.',
      },
    ],
    guidelines: {
      doUse: [
        'Register modals in modalRegistry and open via ModalHost so WebView2 coordination runs automatically.',
      ],
      avoid: ['Do not use legacy components/primitives/Dialog.tsx for application modals.'],
    },
    playground: () => {
      const [open, setOpen] = createSignal(false);
      return (
        <div>
          <Button variant="primary" onClick={() => setOpen(true)}>
            Open ModalShell
          </Button>
          <Show when={open()}>
            <ModalShell
              open={open()}
              title="Canonical ModalShell"
              description="Mounted through ModalHost in production so native WebView2 panes never clip above modals."
              size="sm"
              onClose={() => setOpen(false)}
              footer={
                <div class="flex items-center justify-end gap-2">
                  <Button variant="ghost" onClick={() => setOpen(false)}>
                    Cancel
                  </Button>
                  <Button variant="primary" onClick={() => setOpen(false)}>
                    Confirm
                  </Button>
                </div>
              }
            >
              <p class="m-0 text-body text-fg-secondary">Press Escape or click Confirm to close.</p>
            </ModalShell>
          </Show>
        </div>
      );
    },
  },
  {
    id: 'glass-toast',
    name: 'GlassToastHost',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Floating 16px frosted notification stack triggered via toast.info / success / warning / error.',
    importStatement: "import { GlassToastHost, toast } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/overlay/GlassToastHost.tsx',
    props: [
      { name: 'toast.info / success / warning / error', type: '(message: string) => number', description: 'Spawns a frosted toast notification.' },
      { name: 'toast.dismiss', type: '(id: number) => void', description: 'Programmatically dismisses a toast.' },
    ],
    playground: () => (
      <div class="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => toast.info('Info toast from GlassToastHost')}>
          Info
        </Button>
        <Button size="sm" onClick={() => toast.success('Saved configuration')}>
          Success
        </Button>
        <Button size="sm" onClick={() => toast.warning('Quota below 20%')}>
          Warning
        </Button>
        <Button
          size="sm"
          variant="destructive"
          onClick={() => toast.error('Sidecar exited (code 1)')}
        >
          Error
        </Button>
      </div>
    ),
  },
  {
    id: 'tooltip',
    name: 'Tooltip',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Portaled 8px frosted hover/focus tooltip with snappy-spring origin bloom, viewport-clamped 280px max-width wrapping, and aria-describedby linkage.',
    importStatement: "import { Tooltip } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/overlay/Tooltip.tsx',
    props: [
      {
        name: 'content',
        type: 'JSX.Element',
        description: 'Tooltip content rendered inside the 8px rounded-row surface (auto-wraps; never overflows).',
      },
      {
        name: 'placement',
        type: '"up" | "down" | "left"',
        defaultValue: '"up"',
        description: 'Preferred side relative to trigger; auto-flips to avoid viewport clipping.',
      },
      {
        name: 'align',
        type: '"start" | "center" | "end"',
        defaultValue: '"center"',
        description: 'Cross-axis alignment relative to the trigger.',
      },
      {
        name: 'maxWidth',
        type: 'number',
        defaultValue: '280',
        description: 'Max width in pixels before wrapping (also clamped to viewport width).',
      },
      {
        name: 'open / defaultOpen',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Controlled or initial open state.',
      },
      {
        name: 'children',
        type: '(triggerProps: TooltipTriggerProps) => JSX.Element',
        description: 'Render prop spreading aria-describedby & hover/focus handlers.',
      },
    ],
    playground: () => {
      const [placement, setPlacement] = createSignal<'up' | 'down' | 'left'>('up');
      const [align, setAlign] = createSignal<'start' | 'center' | 'end'>('center');
      return (
        <div class="flex flex-col gap-4">
          <div class="flex flex-wrap items-center justify-center gap-3 rounded-control border border-solid border-border-subtle bg-bg-canvas p-6">
            <Tooltip content="Frosted 8px tooltip" placement={placement()} align={align()}>
              {(triggerProps) => (
                <Button {...triggerProps} size="sm" variant="secondary">
                  Short tooltip
                </Button>
              )}
            </Tooltip>
            <Tooltip
              placement={placement()}
              align={align()}
              content="Long tooltip copy wraps cleanly inside the 280px max-width without overflowing, even with unbroken strings like https://github.com/vCel/usagii/packages/ui/src/primitives/overlay/Tooltip.tsx"
            >
              {(triggerProps) => (
                <Button {...triggerProps} size="sm" variant="secondary">
                  Long &amp; unbroken URL
                </Button>
              )}
            </Tooltip>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <SegmentedControl
              ariaLabel="Tooltip placement"
              compact
              value={placement()}
              onChange={setPlacement}
              options={[
                { value: 'up', label: 'up' },
                { value: 'down', label: 'down' },
                { value: 'left', label: 'left' },
              ]}
            />
            <SegmentedControl
              ariaLabel="Tooltip align"
              compact
              value={align()}
              onChange={setAlign}
              options={[
                { value: 'start', label: 'start' },
                { value: 'center', label: 'center' },
                { value: 'end', label: 'end' },
              ]}
            />
          </div>
        </div>
      );
    },
  },
  {
    id: 'inline-alert',
    name: 'InlineAlert',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Borderless WCAG-AA tonal safety alert banner (boxed & docked) with tone-matched trailing action button slot.',
    importStatement: "import { InlineAlert } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/InlineAlert.tsx',
    props: [
      {
        name: 'tone',
        type: '"error" | "warning"',
        defaultValue: '"error"',
        description: 'WCAG-AA safety palette.',
      },
      {
        name: 'variant',
        type: '"boxed" | "docked"',
        defaultValue: '"boxed"',
        description: 'Borderless tonal card vs docked strip attached above a surface.',
      },
      { name: 'message', type: 'JSX.Element | string', description: 'Alert message.' },
      {
        name: 'action',
        type: 'JSX.Element',
        description: 'Optional trailing action button (auto-tinted to match alert tone).',
      },
      { name: 'id / class', type: 'string', description: 'Optional DOM id and extra layout classes.' },
    ],
    playground: () => {
      const [tone, setTone] = createSignal<'error' | 'warning'>('error');
      const [variant, setVariant] = createSignal<'boxed' | 'docked'>('boxed');
      return (
        <div class="flex flex-col gap-3">
          <InlineAlert
            tone={tone()}
            variant={variant()}
            message={
              tone() === 'error' ? 'Engine sidecar exited with code 1.' : 'Weekly quota below 20%.'
            }
            action={
              <Button size="xs" variant="ghost" onClick={() => toast.info('Retry clicked')}>
                Retry
              </Button>
            }
          />
          <div class="flex flex-wrap gap-2">
            <SegmentedControl
              ariaLabel="Alert tone"
              compact
              value={tone()}
              onChange={setTone}
              options={[
                { value: 'error', label: 'error' },
                { value: 'warning', label: 'warning' },
              ]}
            />
            <SegmentedControl
              ariaLabel="Alert variant"
              compact
              value={variant()}
              onChange={setVariant}
              options={[
                { value: 'boxed', label: 'boxed' },
                { value: 'docked', label: 'docked' },
              ]}
            />
          </div>
        </div>
      );
    },
  },
  {
    id: 'error-boundary-card',
    name: 'ErrorBoundaryCard',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Solid 2.0 <Errored> fallback card isolating pane/plugin render crashes with a destructive Retry action.',
    importStatement: "import { ErrorBoundaryCard } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/ErrorBoundaryCard.tsx',
    props: [
      {
        name: 'title',
        type: 'string',
        defaultValue: '"Surface failed to render"',
        description: 'Heading shown above the captured error message.',
      },
      {
        name: 'retryLabel',
        type: 'string',
        defaultValue: '"Retry"',
        description: 'Label for the recovery PillButton.',
      },
      {
        name: 'onReset',
        type: '() => void',
        description: 'Called before resetting the Solid <Errored> boundary.',
      },
      { name: 'children', type: 'JSX.Element', description: 'Guarded subtree.' },
    ],
    playground: () => {
      const [crashed, setCrashed] = createSignal(true);
      const CrashableChild = () => {
        if (crashed()) {
          throw new Error('TypeError: Cannot read properties of undefined (reading "paneId")');
        }
        return (
          <div class="flex items-center justify-between gap-3 rounded-control border border-solid border-border-subtle bg-bg-canvas px-4 py-3">
            <span class="text-caption text-fg-secondary">
              Surface recovered cleanly inside ErrorBoundaryCard.
            </span>
            <Button size="xs" variant="destructive" onClick={() => setCrashed(true)}>
              Trigger crash
            </Button>
          </div>
        );
      };
      return (
        <ErrorBoundaryCard
          title="Sample ErrorBoundaryCard"
          retryLabel="Retry surface"
          onReset={() => {
            setCrashed(false);
            toast.success('Reset error boundary');
          }}
        >
          <CrashableChild />
        </ErrorBoundaryCard>
      );
    },
  },
];
