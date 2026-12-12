import { createSignal } from 'solid-js';
import {
  ApprovalGateBlock,
  ChecklistBlock,
  ReasoningPillBlock,
} from '../../../features/chat/ChatInlineBlocks';
import type { ComponentDocEntry } from '../types';

export const motionAndBlockDocs: readonly ComponentDocEntry[] = [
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
