import { createSignal } from 'solid-js';
import {
  ApprovalGateBlock,
  ChecklistBlock,
  ReasoningPillBlock,
} from '../../../features/chat/ChatInlineBlocks';
import {
  Button,
  Collapse,
  CollapsibleCard,
  OrbitalIconSpinner,
  Presence,
  Switch,
} from '../../../primitives';
import { BrainIcon } from '../../../primitives/icon';
import type { ComponentDocEntry } from '../types';

export const motionAndBlockDocs: readonly ComponentDocEntry[] = [
  {
    id: 'orbital-spinner',
    name: 'OrbitalIconSpinner',
    section: 'motion-blocks',
    status: 'canonical',
    summary:
      '28×28 SVG whip-spinning dash arc + counter-orbiting dot with generous inner clearance wrapping Hugeicons <BrainIcon /> for live thinking states.',
    importStatement:
      "import { OrbitalIconSpinner } from '../primitives';\nimport { BrainIcon } from '../primitives/icon';",
    sourcePath: 'packages/ui/src/primitives/motion/OrbitalIconSpinner.tsx',
    props: [
      {
        name: 'active',
        type: 'boolean',
        description: 'Renders the orbiting SVG arcs and pulses the inner icon.',
      },
      {
        name: 'children',
        type: 'JSX.Element',
        description: 'Center icon (canonical thinking icon: <BrainIcon />).',
      },
    ],
    playground: () => {
      const [spinning, setSpinning] = createSignal(true);
      return (
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-control border border-solid border-border-subtle bg-bg-canvas px-4 py-3">
          <div class="flex items-center gap-2.5">
            <OrbitalIconSpinner active={spinning()}>
              <BrainIcon class="w-3.5 h-3.5" />
            </OrbitalIconSpinner>
            <span class="text-caption font-label text-fg-primary">
              {spinning() ? 'Thinking through layout invariants…' : 'Thought completed'}
            </span>
          </div>
          <Switch
            ariaLabel="Toggle orbital spinner"
            label="Active"
            checked={spinning()}
            onChange={setSpinning}
          />
        </div>
      );
    },
  },
  {
    id: 'collapse-presence',
    name: 'Collapse, CollapsibleCard & Presence',
    section: 'motion-blocks',
    status: 'canonical',
    summary:
      '480ms/360ms expo-out height accordions and RetainedPresence for exit-animated unmounting.',
    importStatement: "import { Collapse, CollapsibleCard, Presence } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/motion/Collapse.tsx',
    props: [
      { name: 'Collapse.open', type: 'boolean', description: 'Controls animated height reveal (480ms open / 360ms close).' },
      { name: 'CollapsibleCard.title / defaultOpen', type: 'JSX.Element / boolean', description: 'Accordion header and initial state.' },
      { name: 'Presence.when', type: 'boolean', description: 'Retains unmounting DOM until exit handle settles.' },
      { name: 'Presence.origin / enter / exit', type: 'Element | BloomRect / fn', description: 'Optional trigger origin or custom enter/exit motion.' },
    ],
    playground: () => {
      const [expanded, setExpanded] = createSignal(true);
      const [present, setPresent] = createSignal(true);
      return (
        <div class="flex flex-col gap-3">
          <CollapsibleCard title="CollapsibleCard (480ms open / 360ms close)" defaultOpen>
            <p class="m-0 text-caption text-fg-secondary">
              Uses Collapse with ACCORDION_EASE = cubic-bezier(0.16, 1, 0.3, 1).
            </p>
          </CollapsibleCard>
          <div class="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => setExpanded((v) => !v)}>
              {expanded() ? 'Collapse' : 'Expand'} Panel
            </Button>
            <Button size="sm" onClick={() => setPresent((v) => !v)}>
              {present() ? 'Unmount' : 'Mount'} Presence
            </Button>
          </div>
          <Collapse open={expanded()}>
            <div class="rounded-control border border-solid border-border-subtle bg-bg-canvas p-3 text-caption text-fg-secondary">
              Animated height region inside &lt;Collapse /&gt;.
            </div>
          </Collapse>
          <Presence when={present()}>
            <div class="rounded-control border border-solid border-accent-solid bg-accent-subtle px-3 py-2 text-caption text-accent-fg">
              RetainedPresence keeps DOM mounted until exit animation finishes.
            </div>
          </Presence>
        </div>
      );
    },
  },
  {
    id: 'chat-inline-blocks',
    name: 'Chat Inline Blocks',
    section: 'motion-blocks',
    status: 'drift',
    summary:
      'ApprovalGateBlock, ReasoningPillBlock, and ChecklistBlock mounted inside Timeline.tsx via InlineBlockHost.',
    importStatement:
      "import { ApprovalGateBlock, ReasoningPillBlock, ChecklistBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/ChatInlineBlocks.tsx',
    driftNote:
      'Drift #11: 14 feature block files carry @primitive TSDoc tags despite living in features/* instead of primitives/*.',
    props: [
      { name: 'id', type: 'string', description: 'Stable inline block identifier.' },
      { name: 'kind', type: 'InlineBlockKind', description: 'Registry discriminator ("approval-gate", "reasoning-pill", "checklist", etc.).' },
      { name: 'payload', type: 'Block-specific payload', description: 'Typed payload validated per registered block.' },
    ],
    playground: () => {
      const [items, setItems] = createSignal([
        {
          itemId: '1',
          label: 'Mount real Solid 2.0 primitives at ?dev=kit',
          checked: true,
          revision: 1,
        },
        {
          itemId: '2',
          label: 'One dedicated doc page per component with playground & API table',
          checked: true,
          revision: 1,
        },
        {
          itemId: '3',
          label: 'Resolve selected drift items & overhaul docs',
          checked: false,
          revision: 1,
        },
      ]);
      return (
        <div class="flex flex-col gap-3">
          <ApprovalGateBlock
            id="demo-approval"
            kind="approval-gate"
            payload={{
              mode: 'recorded',
              requestId: 'req-demo-1',
              title: 'Run verification suite (bun run verify:changed)',
              toolKey: 'shell',
              decision: 'allow_once',
            }}
          />
          <ReasoningPillBlock
            id="demo-reasoning"
            kind="reasoning-pill"
            payload={{
              live: false,
              activity: [],
              plan: [],
              thoughtText:
                'Structured the live component library with one page per component, interactive playgrounds, API tables, and URL hash navigation.',
              duration: 2400,
            }}
          />
          <ChecklistBlock
            id="demo-checklist"
            kind="checklist"
            payload={{
              title: 'Component Library Rollout',
              items: items(),
              onToggle: (itemId, _revision, nextChecked) => {
                setItems((prev) =>
                  prev.map((row) =>
                    row.itemId === itemId
                      ? { ...row, checked: nextChecked, revision: row.revision + 1 }
                      : row,
                  ),
                );
              },
            }}
          />
        </div>
      );
    },
  },
];
