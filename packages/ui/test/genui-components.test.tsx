import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { JsonPatchOp, UiCapabilityTier } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { Timeline } from '../src/components/chat/Timeline';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { type GenUiBlockPayload, registerGenUiInlineBlocks } from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import { createChatSession } from '../src/lib/chat-session';
import type { ChatSessionIpc, PayloadOf } from '../src/lib/engine-ipc';
import type { GenUiBlockState } from '../src/lib/genui-store';
import { InlineBlockHost } from '../src/primitives';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

afterEach(cleanup);

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const TURN_ID = '22222222-2222-4222-8222-222222222222';

function renderBlock(block: GenUiBlockState, overrides: Partial<GenUiBlockPayload> = {}) {
  const i18n = createI18n('en');
  const registry = createInlineBlockRegistry();
  registerGenUiInlineBlocks(registry);

  return render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <InlineBlockHost<GenUiBlockPayload>
        id={`test-${block.blockId}`}
        kind="genui-block"
        registry={registry}
        payload={{
          block,
          turnActive: true,
          onSubmit: async () => undefined,
          onLocalPatch: () => undefined,
          ...overrides,
        }}
      />
    </PrimitiveI18nProvider>
  ));
}

function makeBlock(
  macro: GenUiBlockState['elements'][string],
  overrides: Partial<GenUiBlockState> = {},
): GenUiBlockState {
  return {
    blockId: 'blk-1',
    turnId: TURN_ID,
    threadId: THREAD_ID,
    sourceTier: 'frontier-spec' as UiCapabilityTier,
    root: 'main',
    elements: { main: macro },
    state: {},
    isComplete: true,
    status: 'ready',
    ...overrides,
  };
}

describe('GenUI frontend macro components', () => {
  test('Diagram renders SVG for flowchart/sequence/er and toggles Source view', () => {
    const flow = renderBlock(
      makeBlock({
        type: 'Diagram',
        props: {
          kind: 'flowchart',
          code: 'flowchart LR\nA[Start] --> B{Check}\nB -->|ok| C[Done]',
        },
      }),
    );
    expect(flow.getByRole('img', { name: 'Flowchart diagram' })).toBeTruthy();
    expect(flow.getByText('Start')).toBeTruthy();
    expect(flow.getByText('Check')).toBeTruthy();

    fireEvent.click(flow.getByRole('button', { name: 'Source' }));
    expect(flow.container.querySelector('pre code')?.textContent).toContain('flowchart LR');
    fireEvent.click(flow.getByRole('button', { name: 'Visual' }));
    expect(flow.getByRole('img', { name: 'Flowchart diagram' })).toBeTruthy();

    cleanup();

    const seq = renderBlock(
      makeBlock({
        type: 'Diagram',
        props: {
          kind: 'sequence',
          code: 'sequenceDiagram\nparticipant U as User\nU->>Engine: Run',
        },
      }),
    );
    expect(seq.getByRole('img', { name: 'Sequence diagram' })).toBeTruthy();
    expect(seq.getAllByText('User').length).toBeGreaterThan(0);
    expect(seq.getByText('Run')).toBeTruthy();

    cleanup();

    const er = renderBlock(
      makeBlock({
        type: 'Diagram',
        props: { kind: 'er', code: 'erDiagram\nTHREAD ||--o{ TURN : owns' },
      }),
    );
    expect(er.getByRole('img', { name: 'ER Diagram diagram' })).toBeTruthy();
    expect(er.getByText('THREAD')).toBeTruthy();
    expect(er.getByText('TURN')).toBeTruthy();
  });

  test('Table sorts via DataTable and emits non-blocking /state patches', () => {
    const patches: JsonPatchOp[][] = [];
    const view = renderBlock(
      makeBlock({
        type: 'Table',
        props: {
          cols: ['Model', 'Latency'],
          rows: [
            ['Slow', '400'],
            ['Fast', '12'],
          ],
          sortable: true,
        },
      }),
      {
        onLocalPatch: (ops) => {
          patches.push([...ops]);
        },
      },
    );

    fireEvent.click(view.getByRole('button', { name: 'Latency' }));
    expect(patches).toEqual([
      [
        { op: 'add', path: '/state/sortCol', value: 1 },
        { op: 'add', path: '/state/sortDir', value: 'asc' },
      ],
    ]);
  });

  test('Choice selects option, submits choiceId, locks when submitted, and displays rejections', async () => {
    const submitted: unknown[] = [];
    const [block, setBlock] = createSignal(
      makeBlock({
        type: 'Choice',
        props: {
          q: 'Deploy target?',
          opts: [
            { id: 'staging', label: 'Staging', desc: 'Pre-prod' },
            { id: 'prod', label: 'Production', desc: 'Live traffic' },
          ],
        },
      }),
    );

    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registry);

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<GenUiBlockPayload>
          id="choice-1"
          kind="genui-block"
          registry={registry}
          payload={{
            block: block(),
            turnActive: true,
            onSubmit: async (val) => {
              submitted.push(val);
              setBlock((prev) => ({
                ...prev,
                status: 'submitted',
                submittedValue: val,
              }));
            },
            onLocalPatch: () => undefined,
          }}
        />
      </PrimitiveI18nProvider>
    ));

    const submitBtn = view.getByRole('button', { name: 'Submit' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    fireEvent.click(view.getByText('Production'));
    expect(submitBtn.disabled).toBe(false);
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(submitted).toEqual([{ choiceId: 'prod' }]);
      expect(view.getByText('Submitted')).toBeTruthy();
      expect(view.getByText('Selected: Production')).toBeTruthy();
    });

    cleanup();

    const rejectedView = renderBlock(
      makeBlock(
        {
          type: 'Choice',
          props: { q: 'Pick?', opts: [{ id: 'a', label: 'A' }] },
        },
        { status: 'rejected', rejectionCode: 'invalid_value' },
      ),
    );
    expect(rejectedView.getByRole('alert').textContent).toBe(
      'Please check your input and try again.',
    );
  });

  test('Form validates numbers and submits typed field values', async () => {
    const submitted: unknown[] = [];
    const view = renderBlock(
      makeBlock({
        type: 'Form',
        props: {
          title: 'Release Config',
          fields: [
            { name: 'tag', label: 'Tag', type: 'text', def: 'v1.0' },
            { name: 'replicas', label: 'Replicas', type: 'number', def: 2 },
            {
              name: 'region',
              label: 'Region',
              type: 'select',
              def: 'us-east',
              opts: ['us-east', 'eu-west'],
            },
            { name: 'canary', label: 'Canary', type: 'boolean', def: false },
          ],
        },
      }),
      {
        onSubmit: async (val) => {
          submitted.push(val);
        },
      },
    );

    const replicasInput = view.getByLabelText('Replicas') as HTMLInputElement;
    fireEvent.input(replicasInput, { target: { value: 'abc' } });
    fireEvent.click(view.getByRole('button', { name: 'Submit' }));
    expect(view.getByText('Enter a valid number.')).toBeTruthy();
    expect(submitted).toHaveLength(0);

    fireEvent.input(replicasInput, { target: { value: '4' } });
    fireEvent.click(view.getByRole('switch'));
    fireEvent.click(view.getByRole('button', { name: 'Submit' }));

    await waitFor(() => {
      expect(submitted).toEqual([{ tag: 'v1.0', replicas: 4, region: 'us-east', canary: true }]);
    });
  });

  test('Tabs sanitizes markdown XSS and dispatches /state/activeTab patch', () => {
    const patches: JsonPatchOp[][] = [];
    const view = renderBlock(
      makeBlock({
        type: 'Tabs',
        props: {
          items: [
            { label: 'Overview', body: 'Safe text <script>alert(1)</script>' },
            { label: 'Notes', body: '**Bold** note' },
          ],
        },
      }),
      {
        onLocalPatch: (ops) => patches.push([...ops]),
      },
    );

    expect(view.container.querySelector('script')).toBeNull();
    expect(view.getByText(/Safe text/)).toBeTruthy();

    fireEvent.click(view.getByRole('tab', { name: 'Notes' }));
    expect(patches).toEqual([[{ op: 'add', path: '/state/activeTab', value: 1 }]]);
    expect(view.getByText('Bold').tagName).toBe('STRONG');
  });

  test('KeyValueCard renders rows cleanly', () => {
    const view = renderBlock(
      makeBlock({
        type: 'KeyValueCard',
        props: {
          title: 'Build Info',
          items: [
            { k: 'status', v: 'passing' },
            { k: 'duration', v: '120ms' },
          ],
        },
      }),
    );
    expect(view.getByText('Build Info')).toBeTruthy();
    expect(view.getByText('status')).toBeTruthy();
    expect(view.getByText('passing')).toBeTruthy();
  });

  test('Timeline + ChatSession end-to-end live subscribeGenUi and submitUiInteraction', async () => {
    let emitPatch: ((payload: PayloadOf<'ui_spec_patch'>, frameId?: string) => void) | undefined;
    const openedThreads: string[] = [];
    const otherThreadId = '33333333-3333-4333-8333-333333333333';
    const delayedSubmit = Promise.withResolvers<never>();
    let failSubmit = false;
    const submittedFrames: Array<PayloadOf<'ui_interaction_submit'>> = [];

    const ipc: ChatSessionIpc = {
      createThread: async () => ({
        threadId: THREAD_ID,
        turnId: null,
        firstSeq: '1',
        lastSeq: '1',
      }),
      listThreads: async () => ({
        items: [
          {
            threadId: THREAD_ID,
            title: 'GenUI Live Thread',
            archived: false,
            pinned: false,
            activeTurnId: TURN_ID,
            lastSeq: '2',
            updatedAt: 1000,
          },
        ],
        nextCursor: null,
      }),
      openThread: async (threadId) => {
        openedThreads.push(threadId);
        return {
          threadId,
          title: 'GenUI Live Thread',
          archived: false,
          pinned: false,
          nextAfterSeq: null,
          rows: [
            {
              seq: '1',
              turnId: TURN_ID,
              kind: 'turn.started',
              presetId: 'builder',
              presetVersion: 1,
              createdAt: 1000,
              payloadJson: JSON.stringify({
                prompt: 'Show choices',
                agent: { route: 'openrouter', model: 'deepseek/deepseek-v3', harnessId: null },
              }),
            },
            {
              seq: '2',
              turnId: TURN_ID,
              kind: 'text.range',
              presetId: 'builder',
              presetVersion: 1,
              createdAt: 1005,
              payloadJson: JSON.stringify({ startByte: 0, text: 'Please select an option:' }),
            },
          ],
        };
      },
      sendTurn: async () => ({ threadId: THREAD_ID, turnId: TURN_ID, firstSeq: '1', lastSeq: '2' }),
      stopTurn: async () => ({ threadId: THREAD_ID, turnId: TURN_ID, firstSeq: '1', lastSeq: '2' }),
      retryTurn: async () => ({
        threadId: THREAD_ID,
        turnId: TURN_ID,
        firstSeq: '1',
        lastSeq: '2',
      }),
      getTurnDisplay: async () => ({
        threadId: THREAD_ID,
        turnId: TURN_ID,
        batch: 1,
        committedSeq: '2',
        delivery: { kind: 'unchanged' },
      }),
      archiveThread: async () => ({
        threadId: THREAD_ID,
        turnId: null,
        firstSeq: '1',
        lastSeq: '2',
      }),
      pinThread: async () => ({ threadId: THREAD_ID, turnId: null, firstSeq: '1', lastSeq: '2' }),
      setThreadFilter: async (f) => f,
      getThreadFilter: async () => 'active',
      searchThreads: async () => [],
      getMessageParts: async () => [],
      readAttachment: async (threadId, refId) => ({ threadId, refId, granted: false }),
      issueGrant: async (refId) => ({ threadId: THREAD_ID, refId, granted: false }),
      revokeGrant: async (refId) => ({ threadId: THREAD_ID, refId, granted: false }),
      getChecklist: async () => [],
      toggleChecklist: async (input) => ({
        kind: 'accepted',
        payload: { threadId: input.threadId, turnId: input.turnId, firstSeq: '1', lastSeq: '2' },
      }),
      splitTurn: async () => ({
        threadId: THREAD_ID,
        sourceThreadId: THREAD_ID,
        sourceTurnId: TURN_ID,
        caretByte: 0,
        firstSeq: '1',
        lastSeq: '2',
      }),
      putBlob: async (input) => ({
        digest: '0'.repeat(64),
        mediaType: input.mediaType,
        width: input.width,
        height: input.height,
        byteLength: 1,
      }),
      getBlob: async (digest) => ({
        digest,
        mediaType: 'image/png',
        width: 1,
        height: 1,
        contentBase64: '',
      }),
      listHarnesses: async () => [],
      upsertCustomHarness: async () => [],
      setThreadWorktree: async (threadId, rootPath) => ({
        threadId,
        rootPath,
        envKind: 'windows',
        distro: null,
        updatedAt: 0,
      }),
      switchHarness: async (input) => ({
        threadId: input.threadId,
        packetId: 'pkt-1',
        digest: '0'.repeat(64),
        prefixHash: '0'.repeat(64),
        selectedCount: 0,
        omittedCount: 0,
        targetRoute: input.targetRoute,
        targetHarnessId: input.targetHarnessId ?? null,
      }),
      listApprovals: async () => [],
      respondApproval: async (input) => ({
        threadId: input.threadId,
        requestId: input.requestId,
        decision: input.decision,
        applied: false,
      }),
      subscribeGenUi: (listener) => {
        emitPatch = listener;
        return () => {
          emitPatch = undefined;
        };
      },
      submitUiInteraction: async (input) => {
        submittedFrames.push(input);
        if (failSubmit) await delayedSubmit.promise;
        return {
          threadId: input.threadId,
          turnId: input.turnId,
          blockId: input.blockId,
          actionId: input.actionId,
          status: 'ok',
        };
      },
    };

    const session = createChatSession(ipc, { pollIntervalMs: 10_000 });
    await session.load();
    await session.selectThread(THREAD_ID);

    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Timeline session={session} inlineBlocks={registry} />
      </PrimitiveI18nProvider>
    ));

    emitPatch?.(
      {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        blockId: 'tool-live-1',
        sourceTier: 'guided-tools',
        patches: [
          { op: 'add', path: '/root', value: 'main' },
          {
            op: 'add',
            path: '/elements/main',
            value: {
              type: 'Choice',
              props: {
                q: 'Which mode?',
                opts: [
                  { id: 'fast', label: 'Fast Mode' },
                  { id: 'safe', label: 'Safe Mode' },
                ],
              },
            },
          },
        ],
        isComplete: true,
      },
      'genui-live-1',
    );

    await waitFor(() => {
      expect(view.getByText('Which mode?')).toBeTruthy();
    });

    fireEvent.click(view.getByText('Safe Mode'));
    fireEvent.click(view.getByRole('button', { name: 'Submit' }));

    await waitFor(() => {
      expect(submittedFrames).toHaveLength(1);
      expect(submittedFrames[0]?.blockId).toBe('tool-live-1');
      expect(submittedFrames[0]?.interaction).toEqual({
        kind: 'submit',
        value: { choiceId: 'safe' },
      });
      expect(view.getByText('Submitted')).toBeTruthy();
    });

    failSubmit = true;
    const pending = session.submitUiInteraction?.({
      turnId: TURN_ID,
      blockId: 'tool-live-1',
      value: { choiceId: 'safe' },
    });
    expect(pending).toBeDefined();
    await session.selectThread(otherThreadId);
    const opensBeforeFailure = openedThreads.length;
    delayedSubmit.reject(new Error('Mock IPC failure'));
    await pending;
    expect(session.activeThreadId()).toBe(otherThreadId);
    expect(openedThreads).toHaveLength(opensBeforeFailure);

    session.dispose();
  });

  test('Steps suppresses redundant ordinal badges while preserving semantic badges', () => {
    const view = renderBlock(
      makeBlock({
        type: 'Steps',
        props: {
          title: 'How Rust Works',
          items: [
            { title: 'Compile', description: 'Native binary', badge: '1' },
            { title: 'Ownership', description: 'One owner', badge: '#2' },
            { title: 'Borrowing', description: '&T or &mut T', badge: 'Step 3' },
            { title: 'Concurrency', description: 'Compile-time safety', badge: 'compile-time' },
          ],
        },
      }),
    );

    const nums = Array.from(view.container.querySelectorAll('.ura-genui-step-num')).map((el) =>
      el.textContent?.trim(),
    );
    expect(nums).toEqual(['1', '2', '3', '4']);

    expect(view.getByText('compile-time')).toBeTruthy();
    expect(view.queryByText('Step 3')).toBeNull();
    expect(view.queryByText('#2')).toBeNull();
  });

  test('Choice supports multi-select, Add note, and Dismiss payloads inside EmbeddedSection', async () => {
    const submitted: unknown[] = [];
    const view = renderBlock(
      makeBlock({
        type: 'Choice',
        props: {
          q: 'Select verification gates',
          multiple: true,
          opts: [
            { id: 'tokens', label: 'UI Tokens' },
            { id: 'oxlint', label: 'Oxlint' },
            { id: 'integration', label: 'Integration' },
          ],
        },
      }),
      {
        onSubmit: async (value) => {
          submitted.push(value);
        },
      },
    );

    expect(view.container.querySelector('[data-embedded-section="true"]')).toBeTruthy();
    fireEvent.click(view.getByLabelText('UI Tokens'));
    fireEvent.click(view.getByLabelText('Oxlint'));
    fireEvent.click(view.getByRole('button', { name: 'Add note' }));
    const noteBox = view.getByLabelText('Additional note') as HTMLTextAreaElement;
    fireEvent.input(noteBox, { target: { value: 'Skip on docs PRs' } });
    fireEvent.click(view.getByRole('button', { name: /Submit \(2\)/i }));

    await waitFor(() => {
      expect(submitted).toEqual([{ choiceIds: ['tokens', 'oxlint'], note: 'Skip on docs PRs' }]);
    });

    cleanup();

    const dismissed: unknown[] = [];
    const [dismissBlock, setDismissBlock] = createSignal(
      makeBlock({
        type: 'Choice',
        props: {
          q: 'Pick layout',
          layout: 'cards',
          opts: [
            { id: 'focused', label: 'Focused' },
            { id: 'split', label: 'Split' },
          ],
        },
      }),
    );
    const i18nDismiss = createI18n('en');
    const registryDismiss = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registryDismiss);
    const dismissView = render(() => (
      <PrimitiveI18nProvider i18n={i18nDismiss}>
        <InlineBlockHost<GenUiBlockPayload>
          id="host-dismiss-choice"
          kind="genui-block"
          registry={registryDismiss}
          payload={{
            block: dismissBlock(),
            turnActive: true,
            onSubmit: async (value) => {
              dismissed.push(value);
              setDismissBlock((prev) => ({
                ...prev,
                status: 'submitted',
                submittedValue: value,
              }));
            },
            onLocalPatch: () => undefined,
          }}
        />
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(dismissView.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => {
      expect(dismissed).toEqual([{ dismissed: true }]);
    });
    expect(dismissView.getByText('Dismissed')).toBeTruthy();
  });

  test('Table paginates rows when pageSize is smaller than row count and MetricBars uses ProgressBar', () => {
    const tableView = renderBlock(
      makeBlock({
        type: 'Table',
        props: {
          title: 'Suites',
          cols: ['Suite'],
          rows: [['core'], ['ui'], ['integration'], ['tokens']],
          pageSize: 2,
        },
      }),
    );

    expect(tableView.getByText('core')).toBeTruthy();
    expect(tableView.queryByText('integration')).toBeNull();
    fireEvent.click(tableView.getByRole('button', { name: 'Next page' }));
    expect(tableView.getByText('integration')).toBeTruthy();

    cleanup();

    const barsView = renderBlock(
      makeBlock({
        type: 'MetricBars',
        props: {
          title: 'Prompt Budget',
          items: [{ label: 'OpenUI prefix', value: 88, tone: 'accent' }],
        },
      }),
    );
    const progress = barsView.getByRole('progressbar', { name: 'OpenUI prefix' });
    expect(progress.getAttribute('aria-valuenow')).toBe('88');
  });
});
