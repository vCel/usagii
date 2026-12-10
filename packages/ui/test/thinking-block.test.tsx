import { afterEach, expect, spyOn, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { PendingApprovalItem, ToolOutputRef } from '@usagii/shared';
import { ThinkingBlock } from '../src/components/chat/thinking/ThinkingBlock';
import { ReasoningPillBlock } from '../src/features/chat/ChatInlineBlocks';
import type { HydratedActivity } from '../src/lib/chat-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

afterEach(cleanup);

const activity: HydratedActivity[] = [
  { kind: 'thought', id: 'thought', text: 'Compare options.\nFull reasoning.' },
];

test('starts open and automatically collapses to the completed duration', () => {
  const [open, setOpen] = createSignal(true);
  const view = render(() => (
    <ThinkingBlock
      live={open()}
      activity={activity}
      plan={[]}
      thoughtText="Compare options."
      duration={5000}
    />
  ));
  expect(view.getByRole('button', { name: /^Thinking/ }).getAttribute('aria-expanded')).toBe(
    'true',
  );
  const list = view.getByRole('list');
  setOpen(false);
  const header = view.getByRole('button', { name: /Thought/ });
  expect(header.getAttribute('aria-expanded')).toBe('false');
  expect(header.querySelector('.ura-thinking-label')?.textContent).toBe('Thought');
  expect(header.querySelector('.ura-thinking-time')?.textContent).toBe('5s');
  expect(view.queryByRole('list')).toBeNull();
  expect(list.closest('[hidden]')?.id).toBe(header.getAttribute('aria-controls') ?? '');
  expect(view.container.contains(list)).toBe(true);
});

test('keeps manual disclosure on completion and renders multi-paragraph reasoning inline without a raw pre box', () => {
  const [open, setOpen] = createSignal(true);
  const view = render(() => (
    <ThinkingBlock
      live={open()}
      activity={[
        {
          kind: 'thought',
          id: 'thought',
          text: 'Compare options.\n\n**Next step**\nFull reasoning.',
        },
      ]}
      plan={[]}
      thoughtText={'Compare options.\n\n**Next step**\nFull reasoning.'}
    />
  ));
  const header = view.getByRole('button', { name: 'Thinking' });
  fireEvent.click(header);
  expect(header.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(header);
  setOpen(false);
  expect(view.getByRole('button', { name: 'Thought' }).getAttribute('aria-expanded')).toBe('true');
  expect(view.container.querySelector('pre')).toBeNull();
  expect(view.queryByRole('button', { name: /full reasoning/i })).toBeNull();
  expect(view.getByText('Compare options.')).toBeTruthy();
  expect(view.getByText('Next step')).toBeTruthy();
  expect(view.getByText('Full reasoning.')).toBeTruthy();
});

test('merges live streaming thoughtText alongside existing activity and exposes aria-busy + orb while live', () => {
  document.documentElement.setAttribute('data-reduced-motion', 'true');
  try {
    const [thought, setThought] = createSignal('Initial thought.');
    const [live, setLive] = createSignal(true);
    const view = render(() => (
      <ThinkingBlock
        live={live()}
        activity={[{ kind: 'thought', id: 'th-1', text: 'Initial thought.' }]}
        plan={[]}
        thoughtText={thought()}
      />
    ));

    const root = view.container.querySelector('.ura-thinking-stack');
    expect(root?.getAttribute('aria-busy')).toBe('true');
    expect(view.container.querySelector('.ura-orbital-spinner[data-active="true"]')).not.toBeNull();

    setThought('Initial thought. More streaming words.');
    expect(view.container.textContent).toContain('More streaming words.');

    setLive(false);
    expect(root?.getAttribute('aria-busy')).toBeNull();
    expect(view.container.querySelector('.ura-orbital-spinner[data-active="true"]')).toBeNull();
    expect(
      view.container.querySelector('.ura-orbital-spinner[data-active="false"]'),
    ).not.toBeNull();
  } finally {
    document.documentElement.removeAttribute('data-reduced-motion');
  }
});

test('separates thinking disclosure from harmonized tool calls card', () => {
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[
        { kind: 'thought', id: 'th-1', text: 'Plan the edit.' },
        {
          kind: 'tool',
          id: 't-1',
          toolCallId: 'c1',
          title: 'read',
          toolKind: 'read',
          status: 'in_progress',
          paths: ['src/app.ts'],
          createdAt: 1000,
          updatedAt: 1400,
        },
        {
          kind: 'tool',
          id: 't-2',
          toolCallId: 'c2',
          title: 'edit',
          toolKind: 'edit',
          status: 'completed',
          paths: ['src/app.ts'],
          createdAt: 1400,
          updatedAt: 2400,
        },
        { kind: 'thought', id: 'th-2', text: 'Verify output.' },
      ]}
      plan={[]}
      thoughtText="Plan the edit.Verify output."
    />
  ));

  expect(view.container.querySelector('.ura-thinking-stack')).not.toBeNull();
  const thoughtHdr = view.getByRole('button', { name: /^Thought/ });
  const toolsHdr = view.getByRole('button', { name: /^Used 2 tools/ });
  expect(thoughtHdr.getAttribute('aria-expanded')).toBe('false');
  expect(toolsHdr.getAttribute('aria-expanded')).toBe('false');
  expect(toolsHdr.querySelectorAll('.ura-tool-icon-badge').length).toBe(2);

  fireEvent.click(toolsHdr);
  expect(toolsHdr.getAttribute('aria-expanded')).toBe('true');
  expect(view.getByText('Edited app.ts')).toBeTruthy();
  expect(view.container.querySelectorAll('.ura-tool-dur-label').length).toBe(2);
  expect(view.container.querySelectorAll('.ura-tool-dur-fill').length).toBe(0);
  expect(view.container.querySelector('.ura-tool-row-prefix')?.textContent).toBe('Read:');
});

test('renders turn-scoped pending approvals inline inside the tool calls card', () => {
  const decisions: string[] = [];
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[]}
      plan={[]}
      thoughtText=""
      pendingApprovals={[
        {
          requestId: 'req-1',
          turnId: 'turn-1',
          toolCallId: 'tc-1',
          toolKind: 'edit',
          title: 'Apply Palette A tokens',
          toolKey: 'edit_file',
        },
      ]}
      onRespondApproval={(requestId, decision) => decisions.push(`${requestId}:${decision}`)}
    />
  ));

  const toolsHdr = view.getByRole('button', { name: /Awaiting approval/ });
  expect(toolsHdr.getAttribute('aria-expanded')).toBe('true');
  expect(view.getByText('Apply Palette A tokens')).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: /Allow once/i }));
  expect(decisions).toEqual(['req-1:allow_once']);
});

test('re-expands a manually collapsed tool card when a new pending approval arrives', () => {
  const decisions: string[] = [];
  const [approvals, setApprovals] = createSignal<PendingApprovalItem[]>([]);
  const view = render(() => (
    <ThinkingBlock
      live={true}
      activity={[
        {
          kind: 'tool',
          id: 't-1',
          toolCallId: 'c1',
          title: 'read',
          toolKind: 'read',
          status: 'in_progress',
          paths: ['src/app.ts'],
          createdAt: 1000,
          updatedAt: 1400,
        },
      ]}
      plan={[]}
      thoughtText=""
      pendingApprovals={approvals()}
      onRespondApproval={(requestId, decision) => decisions.push(`${requestId}:${decision}`)}
    />
  ));

  const toolsHdr = view.container.querySelector('.ura-tools-hdr') as HTMLButtonElement;
  expect(toolsHdr.getAttribute('aria-expanded')).toBe('true');

  // The user collapses the tool card and the approval controls are hidden.
  fireEvent.click(toolsHdr);
  expect(toolsHdr.getAttribute('aria-expanded')).toBe('false');
  expect(view.queryByRole('button', { name: /Allow once/i })).toBeNull();

  // A brand-new pending approval arrives reactively.
  setApprovals([
    {
      requestId: 'req-new',
      turnId: 'turn-1',
      toolCallId: 'tc-new',
      toolKind: 'edit',
      title: 'Apply palette tokens',
      toolKey: 'edit_file',
    },
  ]);

  // The card re-expands automatically and the approval actions are usable.
  expect(toolsHdr.getAttribute('aria-expanded')).toBe('true');
  expect(view.getByText('Apply palette tokens')).toBeTruthy();
  const allowOnce = view.getByRole('button', { name: /Allow once/i });
  expect(allowOnce).toBeTruthy();
  fireEvent.click(allowOnce);
  expect(decisions).toEqual(['req-new:allow_once']);

  // The user can still collapse the card again without it springing back open.
  fireEvent.click(toolsHdr);
  expect(toolsHdr.getAttribute('aria-expanded')).toBe('false');
});

test('counts tool calls rather than grouped steps, paths or plan items', () => {
  const read = {
    kind: 'tool',
    id: 'read-1',
    toolCallId: 'read-1',
    title: 'read',
    toolKind: 'read',
    status: 'completed',
    paths: ['src/app.ts', 'src/util.ts'],
  } as const;
  const search = {
    kind: 'tool',
    id: 'search-1',
    toolCallId: 'search-1',
    title: 'search',
    toolKind: 'search',
    status: 'completed',
    query: 'settings',
  } as const;
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[
        read,
        { ...read, id: 'read-2', toolCallId: 'read-2' },
        { ...read, id: 'read-3', toolCallId: 'read-3' },
        search,
        { ...search, id: 'search-2', toolCallId: 'search-2' },
      ]}
      plan={[{ content: 'Review settings', status: 'completed', priority: 'medium' }]}
      thoughtText=""
    />
  ));
  const toolsHdr = view.getByRole('button', { name: /^Used 5 tools$/ });
  expect(toolsHdr).toBeTruthy();
  fireEvent.click(toolsHdr);
  expect(toolsHdr.getAttribute('aria-expanded')).toBe('true');
});

test('reacts to tool kind changes and exposes hidden status text for tool steps', () => {
  const [kind, setKind] = createSignal<'read' | 'execute'>('read');
  const [status, setStatus] = createSignal<'completed' | 'failed'>('completed');
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[
        {
          kind: 'tool',
          id: 't-1',
          toolCallId: 'c1',
          title: 'read',
          toolKind: kind(),
          status: status(),
          paths: ['src/app.ts'],
          createdAt: 1000,
          updatedAt: 1400,
        },
      ]}
      plan={[]}
      thoughtText=""
    />
  ));

  const rowIcon = () => view.container.querySelector('.ura-tool-row-left svg')?.outerHTML;
  const initialIcon = rowIcon();
  expect(initialIcon).toBeTruthy();
  setKind('execute');
  expect(rowIcon()).not.toBe(initialIcon);

  expect(view.container.textContent).toContain('Completed');
  setStatus('failed');
  expect(view.container.textContent).toContain('Failed');
});

test('auto-collapses thought trail when a tool starts and auto-collapses single tool when it finishes', () => {
  const [activity, setActivity] = createSignal<HydratedActivity[]>([
    { kind: 'thought', id: 'th-1', text: 'Checking repository status.' },
  ]);
  const view = render(() => (
    <ThinkingBlock live={true} activity={activity()} plan={[]} thoughtText="" />
  ));

  const thoughtHdr = () =>
    view.container.querySelector('.ura-thinking-header') as HTMLButtonElement;
  expect(thoughtHdr().getAttribute('aria-expanded')).toBe('true');

  // Tool starts -> thought auto-collapses, tool card opens
  setActivity([
    { kind: 'thought', id: 'th-1', text: 'Checking repository status.' },
    {
      kind: 'tool',
      id: 't-1',
      toolCallId: 'c1',
      title: 'shell',
      toolKind: 'execute',
      status: 'in_progress',
      command: 'git status',
    },
  ]);
  expect(thoughtHdr().getAttribute('aria-expanded')).toBe('false');
  const toolsHdr = () => view.container.querySelector('.ura-tools-hdr') as HTMLButtonElement;
  expect(toolsHdr().getAttribute('aria-expanded')).toBe('true');

  // Single tool finishes -> tool card auto-collapses even while turn is still live
  setActivity([
    { kind: 'thought', id: 'th-1', text: 'Checking repository status.' },
    {
      kind: 'tool',
      id: 't-1',
      toolCallId: 'c1',
      title: 'shell',
      toolKind: 'execute',
      status: 'completed',
      command: 'git status',
      exitCode: 0,
    },
  ]);
  expect(toolsHdr().getAttribute('aria-expanded')).toBe('false');
});

test('shows full thought trail while actively reasoning and caps long trails (>4 segments) once finished', () => {
  const longThought = ['Step one.', 'Step two.', 'Step three.', 'Step four.', 'Step five.'].join(
    '\n\n',
  );
  const [live, setLive] = createSignal(true);
  const view = render(() => (
    <ThinkingBlock
      live={live()}
      activity={[{ kind: 'thought', id: 'th-long', text: longThought }]}
      plan={[]}
      thoughtText={longThought}
    />
  ));

  const wrap = () => view.container.querySelector('.ura-thinking-trail-wrap');
  expect(wrap()?.getAttribute('data-capped')).toBe('false');
  expect(view.queryByRole('button', { name: 'Show full reasoning' })).toBeNull();

  setLive(false);
  fireEvent.click(view.getByRole('button', { name: /Thought/i }));
  expect(wrap()?.getAttribute('data-capped')).toBe('true');
  const toggle = view.getByRole('button', { name: 'Show full reasoning' });
  fireEvent.click(toggle);
  expect(wrap()?.getAttribute('data-capped')).toBe('false');
  expect(view.getByRole('button', { name: 'Hide full reasoning' })).toBeTruthy();
});

type HydratedTool = Extract<HydratedActivity, { kind: 'tool' }>;
const FULL_REF_DIGEST = 'd'.repeat(64);

const executeTool = (overrides: Partial<HydratedTool> = {}): HydratedTool => ({
  kind: 'tool',
  id: 't-1',
  toolCallId: 'c1',
  title: 'shell',
  toolKind: 'execute',
  status: 'completed',
  command: 'bun run build',
  summary: 'short summary',
  exitCode: 0,
  ...overrides,
});

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

function expandToolsAndRow(
  view: ReturnType<typeof render>,
  toolsName: RegExp = /Used 1 tool/,
): HTMLButtonElement {
  fireEvent.click(view.getByRole('button', { name: toolsName }));
  const row = view.container.querySelector('.ura-tool-row-btn') as HTMLButtonElement;
  expect(row).toBeTruthy();
  fireEvent.click(row);
  expect(row.getAttribute('aria-expanded')).toBe('true');
  return row;
}

function controlledPre(view: ReturnType<typeof render>, button: HTMLElement): Element | null {
  const controls = button.getAttribute('aria-controls');
  if (!controls) return null;
  return [...view.container.querySelectorAll('pre')].find((pre) => pre.id === controls) ?? null;
}

test('full output button is absent when there is no fuller output', () => {
  const view = render(() => (
    <ThinkingBlock live={false} activity={[executeTool()]} plan={[]} thoughtText="" />
  ));
  expandToolsAndRow(view);
  expect(view.getByText('short summary')).toBeTruthy();
  expect(view.queryByRole('button', { name: /full output/i })).toBeNull();
});

test('full output button is absent when the inline full output equals the summary', () => {
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[executeTool({ summary: 'same text', fullOutput: 'same text' })]}
      plan={[]}
      thoughtText=""
    />
  ));
  expandToolsAndRow(view);
  expect(view.queryByRole('button', { name: /full output/i })).toBeNull();
});

test('inline full output reveals a second pre below the summary and hides on second click', () => {
  let fetchCalls = 0;
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[executeTool({ fullOutput: 'FULL INLINE OUTPUT' })]}
      plan={[]}
      thoughtText=""
      onFetchToolOutput={async () => {
        fetchCalls += 1;
        return 'should not be fetched';
      }}
    />
  ));
  expandToolsAndRow(view);

  const button = view.getByRole('button', { name: /Show full output · 18 B/ });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(controlledPre(view, button)).toBeNull();
  expect(view.queryByText('FULL INLINE OUTPUT')).toBeNull();

  fireEvent.click(button);
  expect(fetchCalls).toBe(0);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  const fullPre = controlledPre(view, button);
  expect(fullPre?.textContent).toBe('FULL INLINE OUTPUT');
  expect(view.getByText('short summary')).toBeTruthy();

  // Placement: summary pre -> full-output button -> full pre -> exit detail.
  const summaryPre = [...view.container.querySelectorAll('pre')].find(
    (pre) => pre.textContent === 'short summary',
  );
  const exitDetail = view.container.querySelector('.ura-tool-exit-detail');
  expect(summaryPre).toBeTruthy();
  expect(exitDetail?.textContent).toContain('Exit code: 0');
  const follows = (from: Node, to: Node): boolean =>
    (from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  expect(Boolean(summaryPre && follows(summaryPre, button))).toBe(true);
  expect(Boolean(fullPre && follows(button, fullPre))).toBe(true);
  expect(Boolean(exitDetail && fullPre && follows(fullPre, exitDetail))).toBe(true);

  fireEvent.click(view.getByRole('button', { name: /Hide full output/ }));
  expect(view.getByRole('button', { name: /Show full output/ }).getAttribute('aria-expanded')).toBe(
    'false',
  );
  expect(controlledPre(view, button)).toBeNull();
  expect(view.queryByText('FULL INLINE OUTPUT')).toBeNull();
  expect(view.getByText('short summary')).toBeTruthy();
});

test('outputRef full output fetches lazily once, shows loading, then text, and hides on second click', async () => {
  let fetchCalls = 0;
  let resolveFetch: ((text: string | undefined) => void) | undefined;
  const seenDigests: string[] = [];
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[
        executeTool({
          toolKind: 'edit',
          title: 'edit',
          command: undefined,
          paths: ['src/app.ts'],
          summary: 'edit summary',
          fullOutput: undefined,
          outputRef: { digest: FULL_REF_DIGEST, byteLength: 12_345 },
        }),
      ]}
      plan={[]}
      thoughtText=""
      onFetchToolOutput={(ref) => {
        fetchCalls += 1;
        seenDigests.push(ref.digest);
        return new Promise<string | undefined>((resolve) => {
          resolveFetch = resolve;
        });
      }}
    />
  ));
  expandToolsAndRow(view);

  const button = view.getByRole('button', { name: /Show full output · 12\.1 KB/ });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(fetchCalls).toBe(0);

  fireEvent.click(button);
  expect(fetchCalls).toBe(1);
  expect(seenDigests).toEqual([FULL_REF_DIGEST]);
  const loadingButton = view.getByRole('button', { name: /Loading full output/ });
  expect((loadingButton as HTMLButtonElement).disabled).toBe(true);

  resolveFetch?.('LAZY FULL TEXT');
  await flushMicrotasks();
  expect(view.getByText('LAZY FULL TEXT')).toBeTruthy();
  expect(view.getByText('edit summary')).toBeTruthy();
  expect(controlledPre(view, loadingButton)?.textContent).toBe('LAZY FULL TEXT');

  fireEvent.click(view.getByRole('button', { name: /Hide full output/ }));
  expect(view.queryByText('LAZY FULL TEXT')).toBeNull();
  expect(fetchCalls).toBe(1);

  // Re-opening after loading uses the cache and does not fetch again.
  fireEvent.click(view.getByRole('button', { name: /Show full output/ }));
  expect(view.getByText('LAZY FULL TEXT')).toBeTruthy();
  expect(fetchCalls).toBe(1);
});

test('a failing full-output fetch keeps the button usable and a retry succeeds', async () => {
  const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    let fetchCalls = 0;
    const view = render(() => (
      <ThinkingBlock
        live={false}
        activity={[
          executeTool({
            summary: 'short',
            fullOutput: undefined,
            outputRef: { digest: FULL_REF_DIGEST, byteLength: 2048 },
          }),
        ]}
        plan={[]}
        thoughtText=""
        onFetchToolOutput={async () => {
          fetchCalls += 1;
          if (fetchCalls === 1) throw new Error('boom');
          return 'RECOVERED TEXT';
        }}
      />
    ));
    expandToolsAndRow(view);

    fireEvent.click(view.getByRole('button', { name: /Show full output/ }));
    await flushMicrotasks();
    const retryButton = view.getByRole('button', { name: /Full output unavailable — retry/ });
    expect((retryButton as HTMLButtonElement).disabled).toBe(false);
    expect(retryButton.getAttribute('aria-expanded')).toBe('false');
    expect(retryButton.getAttribute('title')).toBe('boom');
    expect(errorSpy.mock.calls.length).toBeGreaterThan(0);

    fireEvent.click(retryButton);
    await flushMicrotasks();
    expect(fetchCalls).toBe(2);
    expect(view.getByText('RECOVERED TEXT')).toBeTruthy();
    const hideButton = view.getByRole('button', { name: /Hide full output/ });
    expect(hideButton.getAttribute('title')).toBeNull();
  } finally {
    errorSpy.mockRestore();
  }
});

test('a step with only an outputRef (no summary) is expandable and reveals the fetched output', async () => {
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[
        executeTool({
          toolKind: 'edit',
          title: 'edit',
          command: undefined,
          paths: ['src/app.ts'],
          summary: undefined,
          fullOutput: undefined,
          outputRef: { digest: FULL_REF_DIGEST, byteLength: 512 },
          exitCode: undefined,
        }),
      ]}
      plan={[]}
      thoughtText=""
      onFetchToolOutput={async () => 'ONLY REF TEXT'}
    />
  ));
  expandToolsAndRow(view);
  expect(view.container.querySelectorAll('pre').length).toBe(0);

  fireEvent.click(view.getByRole('button', { name: /Show full output · 512 B/ }));
  await flushMicrotasks();
  expect(view.getByText('ONLY REF TEXT')).toBeTruthy();
  expect(view.container.querySelectorAll('pre').length).toBe(1);
});

test('an undefined full-output fetch result switches to the failed label and a retry succeeds', async () => {
  const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    let fetchCalls = 0;
    const view = render(() => (
      <ThinkingBlock
        live={false}
        activity={[
          executeTool({
            summary: 'short',
            fullOutput: undefined,
            outputRef: { digest: FULL_REF_DIGEST, byteLength: 1024 },
          }),
        ]}
        plan={[]}
        thoughtText=""
        onFetchToolOutput={async () => {
          fetchCalls += 1;
          return fetchCalls === 1 ? undefined : 'UNDEFINED RETRY TEXT';
        }}
      />
    ));
    expandToolsAndRow(view);

    fireEvent.click(view.getByRole('button', { name: /Show full output · 1 KB/ }));
    await flushMicrotasks();
    const failedButton = view.getByRole('button', { name: /Full output unavailable — retry/ });
    expect((failedButton as HTMLButtonElement).disabled).toBe(false);
    expect(failedButton.getAttribute('aria-expanded')).toBe('false');
    expect(failedButton.getAttribute('title')).toBeNull();

    fireEvent.click(failedButton);
    await flushMicrotasks();
    expect(fetchCalls).toBe(2);
    expect(view.getByText('UNDEFINED RETRY TEXT')).toBeTruthy();
  } finally {
    errorSpy.mockRestore();
  }
});

test('a missing full-output fetcher switches to the failed label and a later click retries', async () => {
  const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const [fetcher, setFetcher] = createSignal<
      ((ref: ToolOutputRef) => Promise<string | undefined>) | undefined
    >(undefined);
    const view = render(() => (
      <ThinkingBlock
        live={false}
        activity={[
          executeTool({
            summary: 'short',
            fullOutput: undefined,
            outputRef: { digest: FULL_REF_DIGEST, byteLength: 1024 },
          }),
        ]}
        plan={[]}
        thoughtText=""
        onFetchToolOutput={fetcher()}
      />
    ));
    expandToolsAndRow(view);

    fireEvent.click(view.getByRole('button', { name: /Show full output · 1 KB/ }));
    await flushMicrotasks();
    const failedButton = view.getByRole('button', { name: /Full output unavailable — retry/ });
    expect((failedButton as HTMLButtonElement).disabled).toBe(false);

    setFetcher(() => async () => 'LATE FETCHER TEXT');
    fireEvent.click(view.getByRole('button', { name: /Full output unavailable — retry/ }));
    await flushMicrotasks();
    expect(view.getByText('LATE FETCHER TEXT')).toBeTruthy();
  } finally {
    errorSpy.mockRestore();
  }
});

test('grouped read tools render one full-output block per outputRef, toggled independently', async () => {
  const refA = 'a'.repeat(64);
  const refB = 'b'.repeat(64);
  const texts: Record<string, string> = {
    [refA]: 'FULL OUTPUT A',
    [refB]: 'FULL OUTPUT B',
  };
  const seenDigests: string[] = [];
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[
        executeTool({
          id: 't-1',
          toolCallId: 'c1',
          title: 'read',
          toolKind: 'read',
          command: undefined,
          summary: undefined,
          exitCode: undefined,
          paths: ['src/a.ts'],
          outputRef: { digest: refA, byteLength: 1024 },
        }),
        executeTool({
          id: 't-2',
          toolCallId: 'c2',
          title: 'read',
          toolKind: 'read',
          command: undefined,
          summary: undefined,
          exitCode: undefined,
          paths: ['src/b.ts'],
          outputRef: { digest: refB, byteLength: 2048 },
        }),
      ]}
      plan={[]}
      thoughtText=""
      onFetchToolOutput={async (ref) => {
        seenDigests.push(ref.digest);
        return texts[ref.digest];
      }}
    />
  ));
  expandToolsAndRow(view, /Used 2 tools/);

  const buttons = view.getAllByRole('button', { name: /Show full output/ });
  expect(buttons).toHaveLength(2);
  expect(buttons[0]?.textContent).toContain('· 1 KB');
  expect(buttons[1]?.textContent).toContain('· 2 KB');
  expect(view.container.textContent).toContain('Read 2 files');
  expect(view.queryByText('FULL OUTPUT A')).toBeNull();
  expect(view.queryByText('FULL OUTPUT B')).toBeNull();
  expect(seenDigests).toEqual([]);

  // Revealing the second ref fetches only that digest and shows only its text.
  const buttonB = buttons[1] as HTMLButtonElement;
  fireEvent.click(buttonB);
  await flushMicrotasks();
  expect(seenDigests).toEqual([refB]);
  expect(view.getByText('FULL OUTPUT B')).toBeTruthy();
  expect(view.queryByText('FULL OUTPUT A')).toBeNull();
  expect(controlledPre(view, buttonB)?.textContent).toBe('FULL OUTPUT B');

  // The first ref then fetches and reveals independently of the second.
  const buttonA = view.getByRole('button', { name: /Show full output · 1 KB/ });
  fireEvent.click(buttonA);
  await flushMicrotasks();
  expect(seenDigests).toEqual([refB, refA]);
  expect(view.getByText('FULL OUTPUT A')).toBeTruthy();
  expect(controlledPre(view, buttonA)?.textContent).toBe('FULL OUTPUT A');

  // Placement: button A -> button B -> B's pre, in ref order.
  const fullBPre = [...view.container.querySelectorAll('pre')].find(
    (pre) => pre.textContent === 'FULL OUTPUT B',
  );
  const follows = (from: Node, to: Node): boolean =>
    (from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  expect(Boolean(buttonA && buttonB && follows(buttonA, buttonB))).toBe(true);
  expect(Boolean(buttonB && fullBPre && follows(buttonB, fullBPre))).toBe(true);

  // Hiding the first ref leaves the second revealed and does not refetch.
  fireEvent.click(view.getByRole('button', { name: /Hide full output · 1 KB/ }));
  expect(view.queryByText('FULL OUTPUT A')).toBeNull();
  expect(view.getByText('FULL OUTPUT B')).toBeTruthy();
  expect(seenDigests).toEqual([refB, refA]);
});

test('a step with both inline and ref outputs renders both reveal blocks', async () => {
  let fetchCalls = 0;
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[
        executeTool({
          summary: 'both summary',
          fullOutput: 'INLINE FULL',
          outputRef: { digest: FULL_REF_DIGEST, byteLength: 2048 },
        }),
      ]}
      plan={[]}
      thoughtText=""
      onFetchToolOutput={async () => {
        fetchCalls += 1;
        return 'REF FULL';
      }}
    />
  ));
  expandToolsAndRow(view);

  const buttons = view.getAllByRole('button', { name: /Show full output/ });
  expect(buttons).toHaveLength(2);
  expect(buttons[0]?.textContent).toContain('· 11 B');
  expect(buttons[1]?.textContent).toContain('· 2 KB');

  fireEvent.click(buttons[0] as HTMLButtonElement);
  expect(view.getByText('INLINE FULL')).toBeTruthy();
  expect(fetchCalls).toBe(0);

  fireEvent.click(view.getByRole('button', { name: /Show full output · 2 KB/ }));
  await flushMicrotasks();
  expect(fetchCalls).toBe(1);
  expect(view.getByText('REF FULL')).toBeTruthy();
});

test('ReasoningPillPayload onFetchToolOutput reaches the tool row', async () => {
  let fetchCalls = 0;
  const view = render(() => (
    <ReasoningPillBlock
      id="reasoning-test"
      kind="reasoning-pill"
      payload={{
        live: false,
        activity: [
          executeTool({
            summary: 'payload summary',
            fullOutput: undefined,
            outputRef: { digest: FULL_REF_DIGEST, byteLength: 1024 },
          }),
        ],
        plan: [],
        thoughtText: '',
        onFetchToolOutput: async (ref) => {
          fetchCalls += 1;
          expect(ref.digest).toBe(FULL_REF_DIGEST);
          return 'PAYLOAD FULL TEXT';
        },
      }}
    />
  ));
  expandToolsAndRow(view);

  fireEvent.click(view.getByRole('button', { name: /Show full output · 1 KB/ }));
  await flushMicrotasks();
  expect(fetchCalls).toBe(1);
  expect(view.getByText('PAYLOAD FULL TEXT')).toBeTruthy();
});
