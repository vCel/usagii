import { expect, mock, test } from 'bun:test';
import { fireEvent, render, within } from '@solidjs/testing-library';
import type { HarnessSummary, ProviderRecord } from '@usagii/shared';
import { Composer } from '../src/components/chat/Composer';
import { ModelEffortCapsule } from '../src/components/chat/composer/ModelEffortCapsule';
import {
  getHarnessOverflow,
  ModelPicker,
  type ModelPickerProps,
} from '../src/components/chat/composer/ModelPicker';
import { createChatSession } from '../src/lib/chat-session';
import { createLocalStorageComposerPort } from '../src/lib/composer-preferences';
import { createEngineIpc } from '../src/lib/engine-ipc';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

function picker(overrides: Partial<ModelPickerProps> = {}) {
  const [harness, setHarness] = createSignal('codex');
  const [open, setOpen] = createSignal(true);
  const onSelectModel = mock(() => {});
  const onToggleFavorite = mock(() => {});
  const ui = render(() => (
    <ModelPicker
      harnesses={[
        { id: 'codex', name: 'Codex', icon: <span /> },
        { id: 'claude', name: 'Claude', icon: <span />, inUse: true },
      ]}
      activeHarnessId={harness()}
      onSelectTab={setHarness}
      models={[
        { modelId: 'one', displayName: 'First', provider: 'Alpha', favorite: true },
        { modelId: 'two', displayName: 'Second', provider: 'Beta', tag: 'Speed' },
      ]}
      selectedModelId="one"
      onSelectModel={onSelectModel}
      onToggleFavorite={onToggleFavorite}
      onAddProvider={() => {}}
      open={open()}
      onClose={() => setOpen(false)}
      {...overrides}
    />
  ));
  return { ui, onSelectModel, onToggleFavorite };
}

test('renders in the popover portal layer, outside a clipping (overflow: hidden) chat column', () => {
  let trigger!: HTMLButtonElement;
  const ui = render(() => (
    <main data-testid="chat-column" style={{ overflow: 'hidden' }}>
      <button type="button" ref={trigger}>
        Fake v1
      </button>
      <ModelPicker
        harnesses={[{ id: 'codex', name: 'Codex', icon: <span /> }]}
        activeHarnessId="codex"
        onSelectTab={() => {}}
        models={[{ modelId: 'one', displayName: 'First', provider: 'Alpha' }]}
        onSelectModel={() => {}}
        onToggleFavorite={() => {}}
        onAddProvider={() => {}}
        open
        onClose={() => {}}
        anchor={() => trigger}
        align="end"
      />
    </main>
  ));
  const surface = ui.container.querySelector<HTMLElement>('.ura-cmp-picker');
  expect(surface).not.toBeNull();
  expect(surface?.closest('[data-popover-portal-layer="true"]')).not.toBeNull();
  expect(ui.getByTestId('chat-column').contains(surface)).toBe(false);
  expect(surface?.classList.contains('ura-popover-portal-surface')).toBe(true);
  expect(surface?.hasAttribute('data-anchor')).toBe(false);
});

test('groups favorites first and retains collapsible provider groups', () => {
  const { ui } = picker();
  const favorites = ui.getByRole('button', { name: /Favorites/ });
  const alpha = ui.getByRole('button', { name: /Alpha/ });
  expect(favorites.compareDocumentPosition(alpha) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(ui.getAllByRole('option', { name: 'First' })).toHaveLength(2);
  fireEvent.click(alpha);
  expect(alpha.getAttribute('aria-expanded')).toBe('false');
  expect(ui.getAllByRole('option', { name: 'First' })).toHaveLength(1);
});

test('only the first rows of a long list run the enter animation', () => {
  const models = Array.from({ length: 256 }, (_, i) => ({
    modelId: `m${i}`,
    displayName: `Model ${i}`,
    provider: 'OpenRouter',
  }));
  const { ui } = picker({ models });
  const rows = ui.container.querySelectorAll('.ura-cmp-model-row');
  expect(rows).toHaveLength(256);
  const animated = ui.container.querySelectorAll('.ura-cmp-model-row.ura-cmp-row-in');
  expect(animated.length).toBeGreaterThan(0);
  expect(animated.length).toBeLessThanOrEqual(12);
  for (const row of animated) {
    expect(row.querySelector('[role="option"]')).not.toBeNull();
    expect(row.querySelector('.ura-cmp-star')).not.toBeNull();
  }
});

test('hides the favorites group when empty and filters on provider, tag and name', () => {
  const { ui } = picker({
    models: [
      { modelId: 'one', displayName: 'First', provider: 'Alpha' },
      { modelId: 'two', displayName: 'Second', provider: 'Beta', tag: 'Speed' },
    ],
  });
  expect(ui.queryByRole('button', { name: /Favorites/ })).toBeNull();
  const filter = ui.getByRole('searchbox');
  for (const query of ['beta', 'speed', 'second']) {
    fireEvent.input(filter, { target: { value: query } });
    expect(ui.getAllByRole('option')).toHaveLength(1);
    expect(ui.queryByRole('option', { name: 'First' })).toBeNull();
  }
  fireEvent.input(filter, { target: { value: 'missing' } });
  expect(ui.getByText('No models match')).toBeTruthy();
});

test('stars do not select and strip keyboard navigation keeps the picker open', () => {
  const { ui, onSelectModel, onToggleFavorite } = picker();
  fireEvent.click(ui.getByRole('button', { name: 'Add Second to favorites' }));
  expect(onToggleFavorite).toHaveBeenCalledWith('codex', 'two');
  expect(onSelectModel).not.toHaveBeenCalled();
  expect(ui.container.querySelectorAll('.ura-cmp-slot')).toHaveLength(6);
  fireEvent.keyDown(ui.getByRole('tab', { name: 'Codex' }), { key: 'ArrowRight' });
  expect(ui.getByRole('tab', { name: 'Claude' }).getAttribute('aria-selected')).toBe('true');
  expect(ui.getByRole('dialog')).toBeTruthy();
  fireEvent.keyDown(ui.getByRole('searchbox'), { key: 'ArrowDown' });
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Enter' });
  expect(onSelectModel).toHaveBeenCalledWith('claude', 'one');
});

test('the strip only shows chevrons in directions with hidden content', () => {
  expect(getHarnessOverflow(0, 300, 350)).toEqual({ start: false, end: true });
  expect(getHarnessOverflow(25, 300, 350)).toEqual({ start: true, end: true });
  expect(getHarnessOverflow(50, 300, 350)).toEqual({ start: true, end: false });
  expect(getHarnessOverflow(0, 300, 300)).toEqual({ start: false, end: false });
});

test('an unavailable in-use harness cannot be selected by mouse or keyboard', () => {
  const onSelectTab = mock(() => {});
  const { ui } = picker({
    onSelectTab,
    harnesses: [
      { id: 'codex', name: 'Codex', icon: <span /> },
      { id: 'claude', name: 'Claude', icon: <span />, inUse: true, unavailable: 'Unavailable' },
      { id: 'local', name: 'Local', icon: <span /> },
    ],
  });
  const unavailable = ui.getByRole('tab', { name: 'Claude' });
  expect(unavailable.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(unavailable);
  expect(onSelectTab).not.toHaveBeenCalled();
  fireEvent.keyDown(ui.getByRole('tab', { name: 'Codex' }), { key: 'ArrowRight' });
  expect(onSelectTab).toHaveBeenCalledWith('local');
});

test('the capsule reflects externally controlled effort and never opens it when disabled', () => {
  const [effortOpen, setEffortOpen] = createSignal(false);
  const [disabled, setDisabled] = createSignal(false);
  const [effort, setEffort] = createSignal(1);
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const ui = render(() => (
    <ModelEffortCapsule
      harnesses={[{ id: 'codex', name: 'Codex', icon: <span />, inUse: true }]}
      activeHarnessId="codex"
      onSelectTab={() => {}}
      models={[]}
      modelName="Example"
      onSelectModel={() => {}}
      onToggleFavorite={() => {}}
      onAddProvider={() => {}}
      effort={effort()}
      onEffortChange={setEffort}
      effortDisabled={disabled()}
      effortOpen={effortOpen()}
      setEffortOpen={setEffortOpen}
      pickerOpen={pickerOpen()}
      setPickerOpen={setPickerOpen}
    />
  ));
  const model = ui.getByRole('button', { name: 'Model: Example' });
  expect(model.getAttribute('title')).toBe('Example');
  expect(model.querySelector('.ura-cmp-capsule-model')?.textContent).toBe('Example');
  fireEvent.click(model);
  expect(ui.getByRole('dialog', { name: 'Model' })).toBeTruthy();
  const effortButton = ui.getByRole('button', { name: 'Effort: Low' });
  expect(effortButton.getAttribute('data-tooltip')).toBe('Effort: Low');
  expect(effortButton.querySelector('.ura-cmp-effort-icon[aria-hidden="true"]')).not.toBeNull();
  fireEvent.click(effortButton);
  expect(ui.queryByRole('dialog', { name: 'Model' })).toBeNull();
  fireEvent.keyDown(ui.getByRole('slider'), { key: 'End' });
  expect(ui.getByRole('button', { name: 'Effort: Max' })).toBeTruthy();
  setDisabled(true);
  expect(ui.queryByRole('dialog', { name: 'Effort' })).toBeNull();
  expect(ui.getByRole('button', { name: 'Effort: Max' }).hasAttribute('disabled')).toBe(true);
});

test('shows a no-harness empty state linking to Harnesses when no harness is available', () => {
  let openedHarnesses = 0;
  let closed = 0;
  const ui = render(() => (
    <ModelPicker
      open
      onClose={() => {
        closed += 1;
      }}
      harnesses={[]}
      activeHarnessId=""
      onSelectTab={() => {}}
      models={[]}
      onSelectModel={() => {}}
      onToggleFavorite={() => {}}
      onAddProvider={() => {}}
      onOpenHarnesses={() => {
        openedHarnesses += 1;
      }}
    />
  ));
  const alert = ui.getByRole('alert');
  expect(alert.textContent).toContain('No harness enabled');
  fireEvent.click(ui.getByRole('button', { name: 'Open Harnesses' }));
  expect(closed).toBe(1);
  expect(openedHarnesses).toBe(1);
});

function acpHarness(harnessId: string, displayName: string, models: HarnessSummary['models']) {
  return {
    harnessId,
    displayName,
    availability: 'available' as const,
    blocker: null,
    verifiedVersion: null,
    enforceableReadOnly: true,
    isCustom: false,
    supportsModel: true,
    supportsEffort: false,
    customEndpointStyles: [],
    models,
  } satisfies HarnessSummary;
}

test('picking a built-in model on a harness whose saved endpoint is bound elsewhere keeps that harness', async () => {
  const values = new Map<string, string>();
  const composerStorage = createLocalStorageComposerPort({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  });
  const ipc = {
    ...createEngineIpc(async () => {
      throw new Error('Unexpected engine request');
    }),
    async listHarnesses() {
      return [
        acpHarness('codex', 'Harness A', []),
        acpHarness('opencode', 'Harness B', [
          { modelId: 'model-n', displayName: 'Model N', provider: 'Builtin', default: true },
        ]),
      ];
    },
  };
  // Custom endpoint P is bound (`useWith`) to harness A.
  const endpoint: ProviderRecord = {
    providerId: 'custom:lab',
    displayName: 'Lab endpoint',
    kind: 'custom',
    compatibility: 'openai-compatible',
    baseUrl: 'http://localhost:9999',
    modelsEndpoint: '/v1/models',
    accessMode: 'local',
    accountAlias: 'Lab endpoint',
    enabled: true,
    available: true,
    unavailableReason: null,
    updatedAt: 1,
    apiStyle: 'openai',
    useWith: 'codex',
    models: [{ modelId: 'model-m', displayName: 'Model M' }],
    hasKey: false,
  };
  const chat = createChatSession(ipc, { composerStorage });
  await chat.refreshHarnesses();
  chat.setRoute('acp');
  // Harness B still holds model M on endpoint P (saved before P was rebound to harness A).
  chat.setModelSelection(
    { modelId: 'model-m', providerId: 'custom:lab' },
    { route: 'acp', harnessId: 'opencode' },
  );
  chat.setSelectedHarnessId('codex');
  chat.setModelSelection({ modelId: null, providerId: null }, { route: 'acp', harnessId: 'codex' });

  const view = render(() => <Composer session={chat} models={{ providers: () => [endpoint] }} />);
  try {
    expect(chat.selectedHarnessId()).toBe('codex');
    fireEvent.click(view.getByRole('button', { name: /^Model:/ }));
    const dialog = within(view.getByRole('dialog', { name: 'Model' }));
    fireEvent.click(dialog.getByRole('tab', { name: 'Harness B' }));
    fireEvent.click(dialog.getAllByRole('option', { name: 'Model N' })[0] as HTMLElement);

    expect(chat.route()).toBe('acp');
    expect(chat.selectedHarnessId()).toBe('opencode');
    expect(chat.modelId()).toBe('model-n');
    expect(chat.providerId()).toBeNull();
  } finally {
    view.unmount();
    chat.dispose();
  }
});
