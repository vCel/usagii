import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { SubagentRunState } from '@usagii/shared';
import {
  formatSubagentNowNextPill,
  registerSubagentInlineBlock,
  type SubagentCardPayload,
} from '../src/features/chat/blocks/SubagentCard';
import { InlineBlockHost } from '../src/primitives/inline-block/InlineBlockHost';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

describe('SubagentCard (InlineBlockRegistry) & Settings -> Orchestration & Subagents', () => {
  afterEach(() => {
    cleanup();
  });

  test('renders non-interactive SubagentCard via InlineBlockHost with Now + Next pill and expandable vertical roadmap drawer', () => {
    const registry = createInlineBlockRegistry();
    const unregister = registerSubagentInlineBlock(registry);

    const run: SubagentRunState = {
      runId: 'sub-run-42',
      profileId: 'implement',
      profileName: 'Implement',
      roleKind: 'implement',
      executionMode: 'acp_subprocess',
      status: 'running',
      currentStep: 2,
      totalSteps: 5,
      activeToolActivity: 'Editing protocol.ts…',
      nextStepLabel: 'Write migration',
      steps: [
        { index: 1, label: 'Inspect protocol', status: 'completed', summary: 'Checked schemas' },
        { index: 2, label: 'Updating protocol.ts', status: 'running' },
        { index: 3, label: 'Write migration', status: 'pending' },
        { index: 4, label: 'Run tests', status: 'pending' },
        { index: 5, label: 'Summarize changes', status: 'pending' },
      ],
    };

    expect(formatSubagentNowNextPill(run)).toBe(
      '2/5 · Updating protocol.ts (Editing protocol.ts…) → Next: Write migration',
    );

    const payload: SubagentCardPayload = { run };
    const { container, getByRole, getByText } = render(() => (
      <InlineBlockHost
        id="block-sub-42"
        kind="subagent-card"
        payload={payload}
        registry={registry}
      />
    ));

    // Collapsed by default showing the Now + Next pill
    const pill = container.querySelector('[data-subagent-pill="true"]');
    expect(pill?.textContent).toBe(
      '2/5 · Updating protocol.ts (Editing protocol.ts…) → Next: Write migration',
    );
    const trigger = getByRole('button');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    // Non-interactive card: zero text inputs or textareas inside the card
    expect(container.querySelectorAll('input, textarea, select').length).toBe(0);

    // Expanding reveals the vertical 1/5 -> 5/5 roadmap drawer
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const roadmap = container.querySelector('[data-subagent-roadmap="sub-run-42"]');
    expect(roadmap).toBeTruthy();
    expect(roadmap?.querySelectorAll('[data-step-index]').length).toBe(5);
    expect(getByText('Checked schemas')).toBeTruthy();
    expect(getByText('Editing protocol.ts…')).toBeTruthy();

    unregister();
  });
});
