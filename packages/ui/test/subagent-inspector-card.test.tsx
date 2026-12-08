import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { PendingApprovalItem, SubagentProfile, SubagentRunState } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { InspectorContent } from '../src/features/inspector';
import {
  formatSubagentModelLabel,
  MAX_COMPACT_CHIPS,
  matchPendingApprovalForRun,
  SubagentInspectorCard,
} from '../src/features/subagents/SubagentInspectorCard';
import { SubagentSideChatPane } from '../src/features/subagents/SubagentSideChatPane';
import type { ChatSession } from '../src/lib/chat-session';

const EXPLORE_PROFILE: SubagentProfile = {
  id: 'explore',
  name: 'Explore',
  role: 'Read-only codebase exploration',
  roleKind: 'explore',
  modelTier: 'lightweight',
  harnessId: 'gemini-cli',
  providerId: 'google',
  modelId: 'google/gemini-2.5-flash',
  reasoningEffort: 'low',
  workspaceMode: 'read_only',
  toolPolicies: { read_file: 'allow', grep_search: 'allow' },
  maxTurns: 8,
};

function makeFiveStepRun(overrides: Partial<SubagentRunState> = {}): SubagentRunState {
  return {
    runId: 'sub-01',
    profileId: 'explore',
    profileName: 'Explore',
    roleKind: 'explore',
    executionMode: 'in_process',
    status: 'completed',
    currentStep: 5,
    totalSteps: 5,
    startedAt: 1000,
    finishedAt: 6000,
    returnEnvelope: 'Mapped 2 call sites cleanly.',
    steps: [
      { index: 1, label: 'Scan Inspector files', status: 'completed', summary: 'Found 3 files.' },
      { index: 2, label: 'Read hunk revert flow', status: 'completed' },
      { index: 3, label: 'Trace Rust protocol', status: 'completed' },
      { index: 4, label: 'Verify thread scoping', status: 'completed' },
      { index: 5, label: 'Return 142-token map', status: 'completed', summary: '2 sites mapped' },
    ],
    ...overrides,
  };
}

describe('SubagentInspectorCard & SubagentSideChatPane', () => {
  afterEach(() => {
    cleanup();
  });

  test('renders clean model subtitle without internal in-process/sub-01 jargon and opens side chat from header button', () => {
    expect(formatSubagentModelLabel('google/gemini-2.5-flash')).toBe('Gemini 2.5 Flash');
    expect(formatSubagentModelLabel('claude-sonnet-4-5')).toBe('Sonnet 4.5');

    const opened: string[] = [];
    const { container, getByRole } = render(() => (
      <SubagentInspectorCard
        run={makeFiveStepRun()}
        profile={EXPLORE_PROFILE}
        onOpenSideChat={(id) => opened.push(id)}
      />
    ));

    const subtitle = container.querySelector('[data-subagent-model-subtitle="true"]');
    expect(subtitle?.textContent).toBe('Gemini 2.5 Flash');
    expect(container.textContent).not.toContain('in-process');
    expect(container.textContent).not.toContain('sub-01');

    const progress = container.querySelector('[data-subagent-progress="true"]');
    expect(progress?.textContent).toBe('5/5');

    fireEvent.click(getByRole('button', { name: 'Open Explore in side chat' }));
    expect(opened).toEqual(['sub-01']);
  });

  test("an 'inherit' (or legacy 'direct-api') profile shows \"Inherit current\", never its unused model or Direct API", () => {
    const inherit: SubagentProfile = { ...EXPLORE_PROFILE, harnessId: 'inherit' };
    const legacy: SubagentProfile = { ...EXPLORE_PROFILE, harnessId: 'direct-api' };
    expect(formatSubagentModelLabel(undefined, inherit, 'Inherit current')).toBe('Inherit current');
    expect(formatSubagentModelLabel(undefined, legacy, 'Inherit current')).toBe('Inherit current');
    // An explicit run model still wins.
    expect(formatSubagentModelLabel('claude-sonnet-4-5', inherit, 'Inherit current')).toBe(
      'Sonnet 4.5',
    );

    const card = render(() => (
      <SubagentInspectorCard
        run={makeFiveStepRun()}
        profile={inherit}
        onOpenSideChat={() => undefined}
      />
    ));
    const subtitle = card.container.querySelector('[data-subagent-model-subtitle="true"]');
    expect(subtitle?.textContent).toBe('Inherit current');
    expect(card.container.textContent).not.toContain('Gemini 2.5 Flash');
    expect(card.container.textContent).not.toContain('Direct API');
    card.unmount();

    const pane = render(() => (
      <SubagentSideChatPane
        runs={[makeFiveStepRun()]}
        activeRunId="sub-01"
        profiles={[legacy]}
        onSelectRun={() => undefined}
      />
    ));
    expect(pane.container.textContent).toContain('Inherit current');
    expect(pane.container.textContent).not.toContain('Gemini 2.5 Flash');
    expect(pane.container.textContent).not.toContain('direct-api');
  });

  test('caps compact collapsed tile at 4 slots (3 tool chips + right-aligned +N overflow pill)', () => {
    expect(MAX_COMPACT_CHIPS).toBe(4);

    const { container } = render(() => (
      <SubagentInspectorCard
        run={makeFiveStepRun()}
        profile={EXPLORE_PROFILE}
        defaultCollapsed
        onOpenSideChat={() => undefined}
      />
    ));

    const strip = container.querySelector('[data-subagent-compact-chips="sub-01"]');
    expect(strip).not.toBeNull();
    const iconChips = strip?.querySelectorAll('[data-subagent-chip="true"]') ?? [];
    const overflowPill = strip?.querySelector('[data-subagent-overflow-pill="true"]');
    expect(iconChips.length).toBe(3);
    expect(overflowPill?.textContent?.trim()).toBe('+2');
  });

  test('renders Needs you approval gate with full-width Decline and Allow buttons', () => {
    const run = makeFiveStepRun({
      runId: 'run-impl-7',
      profileId: 'implement',
      profileName: 'Implement',
      roleKind: 'implement',
      status: 'running',
      currentStep: 2,
    });
    const approval: PendingApprovalItem = {
      requestId: 'apr-sub-run-impl-7-req-42',
      turnId: 'turn-1',
      toolCallId: 'subagent:run-impl-7:tc-1',
      toolKey: 'write_file',
      title: 'Apply edit to InspectorContent.tsx',
      toolKind: 'edit',
    };

    expect(matchPendingApprovalForRun(run, [approval])?.requestId).toBe(
      'apr-sub-run-impl-7-req-42',
    );

    const responses: Array<{ id: string; decision: string }> = [];
    const { container, getByRole } = render(() => (
      <SubagentInspectorCard
        run={run}
        pendingApproval={approval}
        onOpenSideChat={() => undefined}
        onRespondApproval={(id, decision) => responses.push({ id, decision })}
      />
    ));

    expect(container.querySelector('[data-status="needs_you"]')).not.toBeNull();
    fireEvent.click(getByRole('button', { name: 'Decline' }));
    fireEvent.click(getByRole('button', { name: 'Allow' }));
    expect(responses).toEqual([
      { id: 'apr-sub-run-impl-7-req-42', decision: 'reject_once' },
      { id: 'apr-sub-run-impl-7-req-42', decision: 'allow_once' },
    ]);
  });

  test('renders full-width Retry button on failed/cancelled runs', () => {
    const retried: string[] = [];
    const failedRun = makeFiveStepRun({
      runId: 'run-fail-9',
      status: 'cancelled',
      returnEnvelope: 'Declined · worktree cleaned',
    });

    const { getByRole } = render(() => (
      <SubagentInspectorCard
        run={failedRun}
        onOpenSideChat={() => undefined}
        onRetry={(run) => retried.push(run.runId)}
      />
    ));

    const retryBtn = getByRole('button', { name: 'Retry' });
    expect(retryBtn.className).toContain('w-full');
    fireEvent.click(retryBtn);
    expect(retried).toEqual(['run-fail-9']);
  });

  test('SubagentSideChatPane renders roadmap, return envelope, and submits follow-up', () => {
    const sent: Array<{ runId: string; message: string }> = [];
    const run = makeFiveStepRun();

    const { container, getByLabelText, getByRole } = render(() => (
      <SubagentSideChatPane
        runs={[run]}
        activeRunId={run.runId}
        profiles={[EXPLORE_PROFILE]}
        onSelectRun={() => undefined}
        onSendFollowUp={(target, message) => sent.push({ runId: target.runId, message })}
      />
    ));

    expect(container.querySelectorAll('.ura-sa-sc-event').length).toBe(5);
    expect(
      container.querySelector('[data-subagent-sidechat-envelope="true"]')?.textContent,
    ).toContain('Mapped 2 call sites cleanly.');

    const input = getByLabelText('Message Explore…') as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'Check Windows paths too' } });
    fireEvent.click(getByRole('button', { name: 'Send follow-up' }));
    expect(sent).toEqual([{ runId: 'sub-01', message: 'Check Windows paths too' }]);
  });

  function makeLiveRun(overrides: Partial<SubagentRunState> = {}): SubagentRunState {
    return makeFiveStepRun({
      runId: 'run-live',
      status: 'running',
      currentStep: 2,
      finishedAt: undefined,
      returnEnvelope: undefined,
      steps: [
        { index: 1, label: 'Scan Inspector files', status: 'completed' },
        { index: 2, label: 'Read hunk revert flow', status: 'running' },
        { index: 3, label: 'Trace Rust protocol', status: 'pending' },
        { index: 4, label: 'Verify thread scoping', status: 'pending' },
        { index: 5, label: 'Return map', status: 'pending' },
      ],
      ...overrides,
    });
  }

  test('InspectorContent keeps the same card node and collapsed state across live updates', () => {
    const session = new Proxy(
      {},
      {
        // Minimal ChatSession double: list accessors are empty, the rest are falsy.
        get: (_target, key) => {
          if (key === 'activeThreadId') return () => 't-1';
          if (key === 'checklistStale') return () => false;
          if (typeof key === 'string' && /Items$|Approvals$|s$/.test(key)) return () => [];
          return () => undefined;
        },
      },
    ) as unknown as ChatSession;
    const [runs, setRuns] = createSignal<readonly SubagentRunState[]>([makeLiveRun()]);
    const { container, getByRole } = render(() => (
      <InspectorContent session={session} subagentRuns={runs()} />
    ));

    const card = container.querySelector('[data-subagent-worker="run-live"]');
    expect(card).not.toBeNull();
    fireEvent.click(getByRole('button', { name: 'Collapse Explore' }));
    expect(card?.getAttribute('data-collapsed')).toBe('true');

    setRuns([makeLiveRun({ activeToolActivity: 'grep revertHunk' })]);
    setRuns([makeLiveRun({ currentStep: 3, activeToolActivity: 'read protocol.rs' })]);

    const after = container.querySelector('[data-subagent-worker="run-live"]');
    expect(after).toBe(card);
    expect(after?.getAttribute('data-collapsed')).toBe('true');
  });

  test('step tooltip is role="tooltip", described-by its anchor, and closes on collapse', () => {
    const { container, getByRole } = render(() => (
      <SubagentInspectorCard run={makeLiveRun()} onOpenSideChat={() => undefined} />
    ));

    const row = container.querySelector('.ura-sa-step-item');
    expect(row).not.toBeNull();
    fireEvent.pointerEnter(row as Element);
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip).not.toBeNull();
    const tooltipId = tooltip?.getAttribute('id');
    expect(tooltipId).toBeTruthy();
    expect(row?.querySelector('button')?.getAttribute('aria-describedby')).toBe(tooltipId);

    fireEvent.click(getByRole('button', { name: 'Collapse Explore' }));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  test('pending progress segments are disabled and never open the tooltip or side chat', () => {
    const opened: string[] = [];
    const { container } = render(() => (
      <SubagentInspectorCard run={makeLiveRun()} onOpenSideChat={(id) => opened.push(id)} />
    ));

    const pending = container.querySelectorAll('.ura-sa-seg-hit[data-interactive="false"]');
    expect(pending.length).toBe(3);
    for (const seg of pending) {
      const button = seg.querySelector('button');
      expect(button?.disabled).toBe(true);
      fireEvent.pointerEnter(seg);
      fireEvent.click(button as HTMLButtonElement);
    }
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(opened).toEqual([]);

    const active = container.querySelector('.ura-sa-seg-hit[data-interactive="true"] button');
    expect((active as HTMLButtonElement | null)?.disabled).toBe(false);
  });

  test('SubagentSideChatPane keeps its input node and typed text across live updates', () => {
    const [runs, setRuns] = createSignal<readonly SubagentRunState[]>([makeLiveRun()]);
    const { getByLabelText } = render(() => (
      <SubagentSideChatPane
        runs={runs()}
        activeRunId="run-live"
        profiles={[EXPLORE_PROFILE]}
        onSelectRun={() => undefined}
        onSendFollowUp={() => undefined}
      />
    ));

    const input = getByLabelText('Message Explore…') as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'half a thought' } });
    input.focus();

    setRuns([makeLiveRun({ activeToolActivity: 'grep revertHunk' })]);
    setRuns([makeLiveRun({ currentStep: 3 })]);

    const after = getByLabelText('Message Explore…') as HTMLInputElement;
    expect(after).toBe(input);
    expect(after.value).toBe('half a thought');
    expect(document.activeElement).toBe(input);
  });

  test('SubagentSideChatPane shows the empty state when the selected run is not in this thread', () => {
    const { container } = render(() => (
      <SubagentSideChatPane
        runs={[makeLiveRun()]}
        activeRunId="run-from-other-thread"
        onSelectRun={() => undefined}
      />
    ));
    expect(container.querySelector('.ura-sa-sidechat-empty')).not.toBeNull();
    expect(container.querySelector('.ura-sa-sidechat-header')).toBeNull();
  });

  test('SubagentSideChatPane run switcher is a labelled group of pressed toggles', () => {
    const { container } = render(() => (
      <SubagentSideChatPane
        runs={[makeLiveRun(), makeLiveRun({ runId: 'run-two', profileName: 'Review' })]}
        activeRunId="run-live"
        onSelectRun={() => undefined}
      />
    ));
    const switcher = container.querySelector('.ura-sa-sidechat-switcher');
    // <fieldset> carries the implicit role="group".
    expect(switcher?.tagName).toBe('FIELDSET');
    expect(switcher?.getAttribute('aria-label')).toBeTruthy();
    expect(container.querySelector('[role="tablist"]')).toBeNull();
  });
});
