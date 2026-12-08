import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { AutoVerifyConfig, CommittedRow } from '@usagii/shared';
import { createRoot, createSignal } from 'solid-js';
import {
  AutoVerifyReceiptBlock,
  type AutoVerifyReceiptPayload,
} from '../src/features/chat/blocks/AutoVerifyReceipt';
import { AutoVerifySettings } from '../src/features/project-settings/AutoVerifySettings';
import { parseRowsIntoTurns } from '../src/lib/chat-session';
import type { ProjectSettingsIpc } from '../src/lib/engine-ipc';
import { createProjectSettings } from '../src/lib/project-settings';

const TURN = '00000000-0000-4000-8000-0000000000a1';

function row(seq: number, kind: string, payload: Record<string, unknown>): CommittedRow {
  return {
    seq: String(seq),
    turnId: TURN,
    kind,
    payloadJson: JSON.stringify(payload),
    createdAt: seq,
  };
}

describe('auto_verify.result hydration', () => {
  test('keeps the latest receipt per attempt, sorted, and ignores malformed rows', () => {
    const base = { maxRetries: 2, command: 'bun test' };
    const turns = parseRowsIntoTurns(
      [
        row(1, 'turn.started', { prompt: 'go', agent: { route: 'acp' } }),
        row(2, 'auto_verify.result', {
          ...base,
          status: 'running',
          passed: false,
          attempt: 1,
          summary: 'Verifying: bun test',
        }),
        row(3, 'auto_verify.result', {
          ...base,
          status: 'failed',
          passed: false,
          attempt: 1,
          summary: 'bun test failed (exit 1)',
          willRetry: true,
        }),
        row(4, 'auto_verify.result', { status: 'nope' }),
      ],
      new Map(),
    );
    expect(turns[0]?.autoVerify).toEqual([
      {
        ...base,
        status: 'failed',
        passed: false,
        attempt: 1,
        summary: 'bun test failed (exit 1)',
        willRetry: true,
      },
    ]);
  });

  test('turns without receipts carry no autoVerify field', () => {
    const turns = parseRowsIntoTurns([row(1, 'turn.started', { prompt: 'go' })], new Map());
    expect(turns[0]?.autoVerify).toBeUndefined();
  });
});

describe('<AutoVerifyReceiptBlock />', () => {
  afterEach(() => cleanup());

  const payload = (p: Partial<AutoVerifyReceiptPayload>): AutoVerifyReceiptPayload => ({
    status: 'passed',
    attempt: 1,
    maxRetries: 2,
    command: 'bun test',
    summary: '[check passed (exit 0): bun test — 12 pass]',
    ...p,
  });

  test('renders a vector-glyph status pill per state, never a status dot', () => {
    for (const status of ['running', 'passed', 'failed', 'skipped'] as const) {
      const { container, unmount } = render(() => (
        <AutoVerifyReceiptBlock id="r" kind="auto-verify-receipt" payload={payload({ status })} />
      ));
      const pill = container.querySelector('.ura-auto-verify-pill');
      expect(pill?.getAttribute('data-status')).toBe(status);
      expect(pill?.getAttribute('role')).toBe('status');
      expect(pill?.querySelector('svg')).not.toBeNull();
      expect(container.querySelector('[class*="status-dot"]')).toBeNull();
      unmount();
    }
  });

  test('shows the command while running and the receipt afterwards; attempt only on retries', () => {
    const running = render(() => (
      <AutoVerifyReceiptBlock
        id="r"
        kind="auto-verify-receipt"
        payload={payload({ status: 'running' })}
      />
    ));
    expect(running.container.querySelector('.ura-auto-verify-detail')?.textContent).toBe(
      'bun test',
    );
    expect(running.container.querySelector('.ura-auto-verify-attempt')).toBeNull();
    running.unmount();
    const retry = render(() => (
      <AutoVerifyReceiptBlock
        id="r"
        kind="auto-verify-receipt"
        payload={payload({ status: 'failed', attempt: 2, summary: 'bun test failed (exit 1)' })}
      />
    ));
    expect(retry.container.querySelector('.ura-auto-verify-detail')?.textContent).toBe(
      'bun test failed (exit 1)',
    );
    expect(retry.container.querySelector('.ura-auto-verify-attempt')?.textContent).toContain('2');
  });
});

describe('Project settings › Auto-Verify', () => {
  afterEach(() => cleanup());

  function fakeIpc(initial?: AutoVerifyConfig) {
    const saved: Array<{ rootPath: string; autoVerify: AutoVerifyConfig }> = [];
    const ipc: ProjectSettingsIpc = {
      async getProjectSettings(rootPath) {
        return {
          rootPath,
          autoVerify: initial ?? { enabled: false, command: '', maxRetries: 2, timeoutMs: 300_000 },
          isDefault: !initial,
        };
      },
      async setProjectSettings(rootPath, autoVerify) {
        saved.push({ rootPath, autoVerify });
        return { rootPath, autoVerify, isDefault: false };
      },
    };
    return { ipc, saved };
  }

  test('without an open project it explains instead of showing controls', () => {
    const store = createRoot(() => createProjectSettings(() => null));
    const { container } = render(() => <AutoVerifySettings store={store} locale="en" />);
    expect(container.textContent).toContain('Open a project');
    expect(container.querySelector('[role="switch"]')).toBeNull();
  });

  test('requires a command to enable, then saves the draft keyed by the workspace root', async () => {
    const { ipc, saved } = fakeIpc();
    const [root] = createSignal<string | null>('C:\\repo');
    const store = createRoot(() => createProjectSettings(root, ipc));
    const { container, getByRole } = render(() => <AutoVerifySettings store={store} locale="en" />);
    await waitFor(() => expect(store.hydrated()).toBe(true));

    const toggle = getByRole('switch');
    fireEvent.click(toggle);
    const save = getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    await waitFor(() => expect(container.textContent).toContain('Enter a command'));
    expect(saved).toHaveLength(0);

    const input = container.querySelector('input') as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'bunx tsc --noEmit' } });
    fireEvent.click(getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({
      rootPath: 'C:\\repo',
      autoVerify: {
        enabled: true,
        command: 'bunx tsc --noEmit',
        maxRetries: 2,
        timeoutMs: 300_000,
      },
    });
  });
  test('a timeout that is not a whole minute survives a save that only changes the command', async () => {
    const { ipc, saved } = fakeIpc({
      enabled: true,
      command: 'bun test',
      maxRetries: 1,
      timeoutMs: 90_000,
    });
    const [root] = createSignal<string | null>('/repo');
    const store = createRoot(() => createProjectSettings(root, ipc));
    const { container, getByRole } = render(() => <AutoVerifySettings store={store} locale="en" />);
    await waitFor(() => expect(store.autoVerify().timeoutMs).toBe(90_000));
    await waitFor(() =>
      expect((container.querySelector('input') as HTMLInputElement).value).toBe('bun test'),
    );
    fireEvent.input(container.querySelector('input') as HTMLInputElement, {
      target: { value: 'bunx tsc' },
    });
    fireEvent.click(getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.autoVerify).toEqual({
      enabled: true,
      command: 'bunx tsc',
      maxRetries: 1,
      timeoutMs: 90_000,
    });
  });

  test('edits typed while a save is pending are kept when it completes', async () => {
    const { ipc, saved } = fakeIpc();
    let release: (() => void) | undefined;
    const setProjectSettings = ipc.setProjectSettings.bind(ipc);
    ipc.setProjectSettings = async (rootPath, autoVerify) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return setProjectSettings(rootPath, autoVerify);
    };
    const [root] = createSignal<string | null>('/repo');
    const store = createRoot(() => createProjectSettings(root, ipc));
    const { container, getByRole } = render(() => <AutoVerifySettings store={store} locale="en" />);
    await waitFor(() => expect(store.hydrated()).toBe(true));
    const input = () => container.querySelector('input') as HTMLInputElement;
    fireEvent.input(input(), { target: { value: 'command-a' } });
    fireEvent.click(getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(release).toBeDefined());
    fireEvent.input(input(), { target: { value: 'command-b' } });
    release?.();
    await waitFor(() => expect(saved).toHaveLength(1));
    await waitFor(() => expect(store.autoVerify().command).toBe('command-a'));
    expect(input().value).toBe('command-b');
    expect((getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
