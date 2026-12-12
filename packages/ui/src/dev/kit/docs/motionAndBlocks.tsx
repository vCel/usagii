import type { AutoVerifyStatus } from '@usagii/shared';
import { createSignal } from 'solid-js';
import {
  ApprovalGateBlock,
  AutoVerifyReceiptBlock,
  ChecklistBlock,
  GitGraphBlock,
  InlineDiffBlock,
  InlineQuestionCard,
  ReasoningPillBlock,
  SubagentCard,
} from '../../../features/chat/ChatInlineBlocks';
import { Button, SegmentedControl, Switch, toast } from '../../../primitives';
import type { ComponentDocEntry } from '../types';

export const motionAndBlockDocs: readonly ComponentDocEntry[] = [
  {
    id: 'thought-block',
    name: 'Thought Block (ReasoningPillBlock)',
    section: 'motion-blocks',
    status: 'canonical',
    summary:
      'Full-width collapsible reasoning disclosure with BrainIcon + OrbitalIconSpinner, transparent resting state when collapsed, vertical chapter trail, and 240px smart-scroll container.',
    importStatement:
      "import { ReasoningPillBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/components/chat/thinking/ThinkingBlock.tsx',
    keywords: ['thought', 'thinking', 'reasoning', 'trail', 'brain'],
    props: [
      { name: 'live', type: 'boolean', description: 'Activates OrbitalIconSpinner + label shimmer and auto-expands.' },
      { name: 'thoughtText', type: 'string', description: 'Reasoning prose grouped into semantic chapters along a vertical trail.' },
      { name: 'duration', type: 'number', description: 'Elapsed reasoning duration in milliseconds.' },
      { name: 'activity', type: 'readonly HydratedActivity[]', description: 'Optional tool calls rendered in a separate Tool Calls card.' },
    ],
    playground: () => {
      const [live, setLive] = createSignal(false);
      return (
        <div class="flex flex-col gap-3">
          <ReasoningPillBlock
            id="kit-thought-demo"
            kind="reasoning-pill"
            payload={{
              live: live(),
              activity: [],
              plan: [],
              duration: 3200,
              thoughtText:
                'Structured the live component library with one dedicated page per component, interactive playgrounds, API tables, and URL hash navigation.\n\n' +
                'Verified borderless tonal surface hierarchy across Button, Badge, InlineAlert, SectionCard, ActionCardGrid, and ChecklistBlock so every primitive shares one calm grammar.\n\n' +
                'Made Thought disclosures span full width with a full-bleed edge-to-edge toggle button, an invisible resting background when collapsed and unhovered, and a 240px max-height smart-scroll trail so long reasoning chains never clip silently.\n\n' +
                'Double-checked keyboard accessibility and reduced-motion parity across all WAAPI and CSS spring animations.',
            }}
          />
          <Switch label="Live streaming" checked={live()} onChange={setLive} />
        </div>
      );
    },
  },
  {
    id: 'tool-calls-block',
    name: 'Tool Calls Block',
    section: 'motion-blocks',
    status: 'canonical',
    summary:
      'Harmonized Tool Calls disclosure card (via ThinkingBlock) grouping read, search, edit, and execute steps with stacked kind icons, duration, exit chips, and expandable output.',
    importStatement:
      "import { ReasoningPillBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/components/chat/thinking/ThinkingBlock.tsx',
    keywords: ['tool', 'tools', 'exec', 'command', 'output', 'read', 'edit'],
    props: [
      { name: 'activity', type: 'readonly HydratedActivity[]', description: 'Tool execution entries with kind, title, status, locations, command, and output.' },
      { name: 'live', type: 'boolean', description: 'Auto-expands while tools are running and auto-collapses when complete.' },
      { name: 'pendingApprovals', type: 'readonly PendingApprovalItem[]', description: 'Optional inline approval rows docked inside the card.' },
    ],
    playground: () => (
      <ReasoningPillBlock
        id="kit-tools-demo"
        kind="reasoning-pill"
        payload={{
          live: false,
          thoughtText: '',
          plan: [],
          onOpenFile: (path) => toast.info(`Opened ${path} in sidepane`),
          activity: [
            {
              id: 'act-1',
              kind: 'tool',
              toolCallId: 'tool-1',
              toolKind: 'read',
              title: 'Read packages/ui/src/primitives/display/SectionCard.tsx',
              status: 'completed',
              locations: ['packages/ui/src/primitives/display/SectionCard.tsx'],
              paths: ['packages/ui/src/primitives/display/SectionCard.tsx'],
            },
            {
              id: 'act-2',
              kind: 'tool',
              toolCallId: 'tool-2',
              toolKind: 'edit',
              title: 'Edit packages/ui/src/styles/index.css',
              status: 'completed',
              locations: ['packages/ui/src/styles/index.css'],
              paths: ['packages/ui/src/styles/index.css'],
            },
            {
              id: 'act-3',
              kind: 'tool',
              toolCallId: 'tool-3',
              toolKind: 'execute',
              title: 'Run bun run check:ui-tokens',
              status: 'completed',
              command: 'bun run check:ui-tokens',
              output: 'Checked 148 UI files — 0 token or boundary violations.',
              exitCode: 0,
            },
          ],
        }}
      />
    ),
  },
  {
    id: 'checklist-block',
    name: 'ChecklistBlock',
    section: 'motion-blocks',
    status: 'canonical',
    summary:
      'Borderless tonal checklist card with inline mini progress bar, done/total pill, FLIP row glides, and interactive toggleable task rows.',
    importStatement: "import { ChecklistBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/ChatInlineBlocks.tsx',
    keywords: ['checklist', 'todo', 'tasks', 'plan', 'progress'],
    props: [
      { name: 'title', type: 'string', description: 'Card heading (defaults to localized Task List heading).' },
      { name: 'plan', type: 'readonly HydratedPlanEntry[]', description: 'Read-only agent plan entries (completed / in_progress / pending).' },
      { name: 'items', type: 'readonly ChecklistItemPayload[]', description: 'Interactive checkable items with revision tracking.' },
      { name: 'onToggle', type: '(itemId, revision, nextChecked) => void', description: 'Called when a user toggles a checklist item.' },
      { name: 'embedded', type: 'boolean', defaultValue: 'false', description: 'Renders the task list without the outer CollapsibleCard frame.' },
    ],
    playground: () => {
      const [items, setItems] = createSignal([
        { itemId: '1', label: 'Mount real Solid 2.0 primitives at ?dev=kit', checked: true, revision: 1 },
        { itemId: '2', label: 'One dedicated doc page per component with playground & API table', checked: true, revision: 1 },
        { itemId: '3', label: 'Resolve selected drift items & overhaul docs', checked: false, revision: 1 },
      ]);
      return (
        <ChecklistBlock
          id="kit-checklist-demo"
          kind="checklist"
          payload={{
            title: 'Component Library Rollout',
            plan: [{ content: 'Polish inline chat blocks', status: 'in_progress', priority: 'medium' }],
            items: items(),
            onToggle: (itemId, _rev, nextChecked) => {
              setItems((prev) =>
                prev.map((item) =>
                  item.itemId === itemId
                    ? { ...item, checked: nextChecked, revision: item.revision + 1 }
                    : item,
                ),
              );
            },
          }}
        />
      );
    },
  },
  {
    id: 'approval-gate-block',
    name: 'ApprovalGateBlock',
    section: 'motion-blocks',
    status: 'canonical',
    summary:
      'Inline permission gate for sensitive tool executions with Allow Once, Allow in Thread, and Reject actions plus recorded decision state.',
    importStatement: "import { ApprovalGateBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/ChatInlineBlocks.tsx',
    keywords: ['approval', 'gate', 'permission', 'security', 'confirm'],
    props: [
      { name: 'mode', type: '"pending" | "recorded"', description: 'Pending interactive prompt vs immutable recorded decision.' },
      { name: 'items', type: 'readonly PendingApprovalItem[]', description: 'Pending approval requests (when mode === "pending").' },
      { name: 'onRespond', type: '(requestId, decision) => void', description: 'Handles allow_once, allow_tool_in_thread, or reject_once.' },
    ],
    playground: () => {
      const [decision, setDecision] = createSignal<string | null>(null);
      return (
        <div class="flex flex-col gap-3">
          <ApprovalGateBlock
            id="kit-approval-demo"
            kind="approval-gate"
            payload={
              decision()
                ? {
                    mode: 'recorded',
                    requestId: 'req-kit',
                    title: 'Run bun run verify',
                    toolKey: 'shell.exec',
                    decision: decision() ?? undefined,
                  }
                : {
                    mode: 'pending',
                    items: [
                      {
                        requestId: 'req-kit',
                        turnId: 'turn-kit',
                        toolCallId: 'call-kit',
                        title: 'Run bun run verify',
                        toolKey: 'shell.exec',
                        toolKind: 'execute',
                      },
                    ],
                    onRespond: (_id, d) => setDecision(d),
                  }
            }
          />
          {decision() && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setDecision(null)}>
                Reset approval gate
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: 'inline-diff-block',
    name: 'InlineDiffBlock',
    section: 'motion-blocks',
    status: 'canonical',
    summary:
      'Collapsible unified diff preview for edited files with per-hunk Revert and Ask actions.',
    importStatement: "import { InlineDiffBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/ChatInlineBlocks.tsx',
    keywords: ['diff', 'patch', 'hunk', 'file', 'edit', 'code'],
    props: [
      { name: 'toolCallId', type: 'string', description: 'Associated tool call identifier.' },
      { name: 'filePath', type: 'string', description: 'Relative path of the modified file.' },
      { name: 'hunks', type: 'readonly InlineDiffHunkItem[]', description: 'Unified diff hunks with line ranges and patch text.' },
      { name: 'onRevertHunk / onAskHunk', type: 'function', description: 'Optional per-hunk revert and follow-up question handlers.' },
    ],
    playground: () => (
      <InlineDiffBlock
        id="kit-diff-demo"
        kind="inline-diff"
        payload={{
          toolCallId: 'diff-1',
          title: 'Edit SectionCard.tsx',
          filePath: 'packages/ui/src/primitives/display/SectionCard.tsx',
          summary: 'Borderless tonal surface & zero-snap Collapse body',
          exitCode: 0,
          hunks: [
            {
              hunkId: 'hunk-1',
              header: '@@ -68,7 +68,7 @@ export function SectionCard',
              startLine: 68,
              endLine: 74,
              patch:
                '- class="ura-ctx-card"\n' +
                '+ class={props.collapsible ? "ura-ctx-card ura-ctx-card-collapsible" : "ura-ctx-card"}\n' +
                '  data-section-card={props.collapsible ? (isOpen() ? "open" : "collapsed") : "open"}',
            },
          ],
          onRevertHunk: () => toast.warning('Revert hunk clicked'),
          onAskHunk: () => toast.info('Ask about hunk clicked'),
        }}
      />
    ),
  },
  {
    id: 'inline-question-card',
    name: 'InlineQuestionCard',
    section: 'motion-blocks',
    status: 'canonical',
    summary:
      'Clarification pause card rendered inline in the chat stream with pill option choices and optional free-text answer input.',
    importStatement:
      "import { InlineQuestionCard } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/blocks/InlineQuestionCard.tsx',
    keywords: ['question', 'clarification', 'prompt', 'choice', 'input'],
    props: [
      { name: 'questionId', type: 'string', description: 'Unique clarification id.' },
      { name: 'prompt', type: 'string', description: 'Question text shown to the user.' },
      { name: 'options', type: 'readonly InlineQuestionOption[]', description: 'Selectable quick-answer options.' },
      { name: 'allowFreeText', type: 'boolean', defaultValue: 'false', description: 'Shows an inline text input for custom replies.' },
      { name: 'onAnswer', type: '(questionId, answer) => void | Promise<void>', description: 'Submits the chosen option or custom text.' },
    ],
    playground: () => {
      const [answered, setAnswered] = createSignal<string | undefined>(undefined);
      return (
        <div class="flex flex-col gap-3">
          <InlineQuestionCard
            id="kit-question-demo"
            kind="inline_question"
            payload={{
              questionId: 'q-1',
              prompt: 'Which radius scale should floating popovers use?',
              allowFreeText: true,
              answeredValue: answered(),
              options: [
                { id: '14px', label: '14px (--ura-radius-floating)' },
                { id: '12px', label: '12px (--ura-radius-control)' },
                { id: '16px', label: '16px (--ura-radius-panel)' },
              ],
              onAnswer: (_qid, ans) => {
                setAnswered(ans.text);
                toast.success(`Answered: ${ans.text}`);
              },
            }}
          />
          {answered() && (
            <div>
              <Button size="xs" variant="secondary" onClick={() => setAnswered(undefined)}>
                Reset question
              </Button>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: 'subagent-card',
    name: 'SubagentCard',
    section: 'motion-blocks',
    status: 'canonical',
    summary:
      'Inline subagent worker card displaying role, Now + Next summary pill, step roadmap, and bounded return envelope.',
    importStatement: "import { SubagentCard } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/blocks/SubagentCard.tsx',
    keywords: ['subagent', 'worker', 'delegation', 'steps', 'roadmap'],
    props: [
      { name: 'run', type: 'SubagentRunState', description: 'Live subagent state including status, steps, activeToolActivity, and returnEnvelope.' },
      { name: 'defaultOpen', type: 'boolean', defaultValue: 'false', description: 'Initial expanded state of the card.' },
    ],
    playground: () => (
      <SubagentCard
        id="kit-subagent-demo"
        kind="subagent-card"
        payload={{
          defaultOpen: true,
          run: {
            runId: 'run-kit-1',
            profileId: 'explore',
            profileName: 'Explore Scout',
            roleKind: 'explore',
            executionMode: 'in_process',
            status: 'running',
            currentStep: 2,
            totalSteps: 3,
            activeToolActivity: 'Scanning packages/ui/src/styles/index.css',
            nextStepLabel: 'Report drift findings',
            steps: [
              { index: 1, label: 'Map overlay primitives', status: 'completed', summary: 'Found 5 overlay modules' },
              { index: 2, label: 'Inspect CSS token rules', status: 'running' },
              { index: 3, label: 'Report drift findings', status: 'pending' },
            ],
          },
        }}
      />
    ),
  },
  {
    id: 'auto-verify-receipt',
    name: 'AutoVerifyReceiptBlock',
    section: 'motion-blocks',
    status: 'canonical',
    summary:
      'Compact 9999px status pill showing automated verification results (running with OrbitalIconSpinner, passed, failed, or cancelled).',
    importStatement:
      "import { AutoVerifyReceiptBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/blocks/AutoVerifyReceipt.tsx',
    keywords: ['verify', 'receipt', 'tests', 'status', 'pill'],
    props: [
      { name: 'status', type: '"running" | "passed" | "failed" | "cancelled"', description: 'Current verification state.' },
      { name: 'command', type: 'string', description: 'Verification command executed.' },
      { name: 'summary', type: 'string', description: 'One-line outcome summary.' },
      { name: 'attempt / maxRetries', type: 'number', description: 'Retry counter shown when self-heal retries are configured.' },
    ],
    playground: () => {
      const [status, setStatus] = createSignal<AutoVerifyStatus>('passed');
      return (
        <div class="flex flex-col gap-3">
          <AutoVerifyReceiptBlock
            id="kit-verify-demo"
            kind="auto-verify-receipt"
            payload={{
              status: status(),
              attempt: 1,
              maxRetries: 2,
              command: 'bun run verify:changed',
              summary:
                status() === 'passed'
                  ? '42 tests passed in 1.8s'
                  : status() === 'running'
                    ? 'Running changed UI specs…'
                    : status() === 'failed'
                      ? '1 assertion failed in badge.test.tsx'
                      : 'Cancelled by user',
            }}
          />
          <SegmentedControl
            ariaLabel="Receipt status"
            compact
            value={status()}
            onChange={setStatus}
            options={[
              { value: 'running', label: 'running' },
              { value: 'passed', label: 'passed' },
              { value: 'failed', label: 'failed' },
              { value: 'cancelled', label: 'cancelled' },
            ]}
          />
        </div>
      );
    },
  },
  {
    id: 'git-graph-block',
    name: 'GitGraphBlock',
    section: 'motion-blocks',
    status: 'canonical',
    summary:
      'Inline commit graph block wrapping <CommitGraph variant="inline" /> with branch refs and Open Git action.',
    importStatement: "import { GitGraphBlock } from '../features/chat/ChatInlineBlocks';",
    sourcePath: 'packages/ui/src/features/chat/ChatInlineBlocks.tsx',
    keywords: ['git', 'commits', 'graph', 'history', 'branch'],
    props: [
      { name: 'title / subtitle', type: 'string', description: 'Graph heading and branch summary.' },
      { name: 'statusLabel / statusTone', type: 'string / tone', description: 'Optional status badge in header.' },
      { name: 'items', type: 'readonly CommitGraphItem[]', description: 'Ordered commit nodes.' },
      { name: 'onOpenGit', type: '() => void', description: 'Opens the full Git pane.' },
    ],
    playground: () => (
      <GitGraphBlock
        id="kit-git-demo"
        kind="git-graph"
        payload={{
          title: 'docs/component-library-and-radii',
          subtitle: '3 recent commits',
          statusLabel: 'ahead 3',
          statusTone: 'info',
          onOpenGit: () => toast.info('Opened Git workspace'),
          items: [
            {
              id: '166b230d',
              shortId: '166b230',
              title: 'feat(ui): minimalist DataTable redesign & Animations section',
              author: 'usagii',
              timeLabel: '2m ago',
              parents: ['b72efca3'],
              refs: ['HEAD'],
              tone: 'accent',
            },
            {
              id: 'b72efca3',
              shortId: 'b72efca',
              title: 'style(ui): widen OrbitalIconSpinner orbit and use BrainIcon',
              author: 'usagii',
              timeLabel: '6m ago',
              parents: ['5c971606'],
            },
            {
              id: '5c971606',
              shortId: '5c97160',
              title: 'style(ui): redesign ActionCardGrid with horizontal add card',
              author: 'usagii',
              timeLabel: '11m ago',
            },
          ],
        }}
      />
    ),
  },
];
