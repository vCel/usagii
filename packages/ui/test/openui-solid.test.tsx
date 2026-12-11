import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { UiCapabilityTier } from '@usagii/shared';
import { z } from 'zod';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import {
  type GenUiBlockPayload,
  registerGenUiInlineBlocks,
  usagiiOpenUiLibrary,
} from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import type { GenUiBlockState } from '../src/lib/genui-store';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { InlineBlockHost } from '../src/primitives';
import {
  defineComponent,
  defineLibrary,
  type OpenUiActionPayload,
  OpenUiRenderer,
} from '../src/primitives/genui/openui-solid';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

afterEach(cleanup);

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const TURN_ID = '22222222-2222-4222-8222-222222222222';

describe('openui-solid standalone SolidJS renderer', () => {
  test('streams incremental OpenUI Lang lines and reconciles leaf signals without unmounting parent cards', () => {
    let cardMountCount = 0;

    const TextItem = defineComponent({
      name: 'TextItem',
      description: 'Leaf text display',
      props: z.object({ label: z.string() }),
      component: (ctx) => <span data-testid="leaf-text">{ctx.props.label}</span>,
    });

    const Panel = defineComponent({
      name: 'Panel',
      description: 'Parent card container',
      props: z.object({
        title: z.string(),
        children: z.array(z.any()),
      }),
      component: (ctx) => {
        cardMountCount += 1;
        return (
          <section data-testid="parent-panel">
            <h3 data-testid="panel-title">{ctx.props.title}</h3>
            <div>{ctx.renderNode(ctx.props.children)}</div>
          </section>
        );
      },
    });

    const lib = defineLibrary({
      components: [Panel, TextItem],
      root: 'Panel',
    });

    const [streamText, setStreamText] = createSignal(
      'root = Panel("Initial", [a])\na = TextItem("Step 1")',
    );
    const [isStreaming, setIsStreaming] = createSignal(true);

    const view = render(() => (
      <OpenUiRenderer library={lib} streamText={streamText()} isStreaming={isStreaming()} />
    ));

    expect(cardMountCount).toBe(1);
    const panelEl = view.getByTestId('parent-panel');
    expect(view.getByTestId('panel-title').textContent).toBe('Initial');
    expect(view.getAllByTestId('leaf-text').map((el) => el.textContent)).toEqual(['Step 1']);

    // Stream an additional child and mutate the title — parent Panel must NOT remount.
    setStreamText(
      ['root = Panel("Updated", [a, b])', 'a = TextItem("Step 1")', 'b = TextItem("Step 2")'].join(
        '\n',
      ),
    );
    setIsStreaming(false);

    expect(cardMountCount).toBe(1);
    expect(view.getByTestId('parent-panel')).toBe(panelEl);
    expect(view.getByTestId('panel-title').textContent).toBe('Updated');
    expect(view.getAllByTestId('leaf-text').map((el) => el.textContent)).toEqual([
      'Step 1',
      'Step 2',
    ]);
  });

  test('evaluates and updates $variables local state reactively and notifies onStateChange', () => {
    const stateSnapshots: Array<Readonly<Record<string, unknown>>> = [];
    let counterMounts = 0;

    const Counter = defineComponent({
      name: 'Counter',
      description: 'Interactive local $variable counter',
      props: z.object({
        label: z.string(),
        value: z.number(),
      }),
      component: (ctx) => {
        counterMounts += 1;
        return (
          <div>
            <span data-testid="counter-display">
              {ctx.props.label}: {String(ctx.props.value)}
            </span>
            <button
              type="button"
              data-testid="inc-btn"
              onClick={() => {
                const current = Number(ctx.getState('count') ?? 0);
                ctx.setState('$count', current + 1);
              }}
            >
              Increment
            </button>
          </div>
        );
      },
    });

    const lib = defineLibrary({
      components: [Counter],
    });

    const program = ['$count = 1', 'root = Counter("Clicks", $count)'].join('\n');

    const view = render(() => (
      <OpenUiRenderer
        library={lib}
        streamText={program}
        isStreaming={false}
        onStateChange={(next) => stateSnapshots.push(next)}
      />
    ));

    expect(counterMounts).toBe(1);
    expect(view.getByTestId('counter-display').textContent).toBe('Clicks: 1');

    fireEvent.click(view.getByTestId('inc-btn'));
    expect(view.getByTestId('counter-display').textContent).toBe('Clicks: 2');
    expect(counterMounts).toBe(1);
    expect(stateSnapshots.at(-1)).toMatchObject({ $count: 2 });

    fireEvent.click(view.getByTestId('inc-btn'));
    expect(view.getByTestId('counter-display').textContent).toBe('Clicks: 3');
    expect(counterMounts).toBe(1);
  });

  test('preserves edits and updates untouched defaults when the host echoes a full snapshot', () => {
    const Panel = defineComponent({
      name: 'Panel',
      description: 'Two local values',
      props: z.object({ edited: z.number(), untouched: z.number() }),
      component: (ctx) => (
        <button type="button" onClick={() => ctx.setState('$edited', 9)}>
          {ctx.props.edited}:{ctx.props.untouched}
        </button>
      ),
    });
    const library = defineLibrary({ components: [Panel] });
    const [state, setState] = createSignal<Readonly<Record<string, unknown>>>({ $edited: 8 });
    const [source, setSource] = createSignal(
      '$edited = 1\n$untouched = 2\nroot = Panel($edited, $untouched)',
    );
    const view = render(() => (
      <OpenUiRenderer
        library={library}
        streamText={source()}
        initialState={state()}
        onStateChange={setState}
        isStreaming
      />
    ));
    expect(view.getByRole('button').textContent).toBe('8:2');
    fireEvent.click(view.getByRole('button'));
    setSource('$edited = 3\n$untouched = 4\nroot = Panel($edited, $untouched)');
    expect(view.getByRole('button').textContent).toBe('9:4');
  });

  test('dispatches structured onAction payloads with actionName, sourceComponentId, and context', () => {
    const actions: OpenUiActionPayload[] = [];

    const ActionButton = defineComponent({
      name: 'ActionButton',
      description: 'Triggers a named action',
      props: z.object({ label: z.string(), target: z.string() }),
      component: (ctx) => (
        <button
          type="button"
          data-testid="action-btn"
          onClick={() => ctx.dispatchAction('deploy', { target: ctx.props.target })}
        >
          {ctx.props.label}
        </button>
      ),
    });

    const lib = defineLibrary({ components: [ActionButton] });

    const view = render(() => (
      <OpenUiRenderer
        library={lib}
        streamText={'root = ActionButton("Deploy", "prod")'}
        isStreaming={false}
        onAction={(payload) => actions.push(payload)}
      />
    ));

    fireEvent.click(view.getByTestId('action-btn'));
    expect(actions).toEqual([
      {
        actionName: 'deploy',
        sourceComponentId: 'root',
        context: { target: 'prod' },
      },
    ]);
  });

  test('binds premade --ura-* GenUI primitives (Stack, Card, Choice, KeyValueCard) and forwards submits via InlineBlockHost', async () => {
    const submitted: unknown[] = [];
    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registry);

    const openuiSource = [
      'root = Stack([summary, pick], "vertical", "md")',
      'summary = Card("Environment", [kv])',
      'kv = KeyValueCard("Runtime", [{k: "engine", v: "bun"}, {k: "ui", v: "solid"}])',
      'pick = Choice("Select target?", [{id: "staging", label: "Staging"}, {id: "prod", label: "Production"}])',
    ].join('\n');

    const block: GenUiBlockState = {
      blockId: 'openui-blk-1',
      turnId: TURN_ID,
      threadId: THREAD_ID,
      sourceTier: 'frontier-spec' as UiCapabilityTier,
      root: null,
      elements: {},
      state: { openuiSource },
      isComplete: true,
      status: 'ready',
    };

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<GenUiBlockPayload>
          id="host-openui-1"
          kind="genui-block"
          registry={registry}
          payload={{
            block,
            turnActive: true,
            onSubmit: async (value) => {
              submitted.push(value);
            },
            onLocalPatch: () => undefined,
          }}
        />
      </PrimitiveI18nProvider>
    ));

    expect(view.getByText('Environment')).toBeTruthy();
    expect(view.getByText('bun')).toBeTruthy();
    expect(view.getByText('Select target?')).toBeTruthy();

    // Select Staging option and submit -> emits structured payload to onSubmit.
    const stagingRadio = view.getByLabelText('Staging');
    fireEvent.click(stagingRadio);
    const submitBtn = view.getByRole('button', { name: /submit/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(submitted).toEqual([{ choiceId: 'staging', componentKey: expect.any(String) }]);
    });
  });

  test('keeps inline and named Choice receipts separate and wraps OpenUI form fields', async () => {
    const submitted: unknown[] = [];
    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registry);

    const openuiSource = [
      'root = Stack([Choice("First?", [{id: "a", label: "Alpha"}], "Send first"), root_0, form], "vertical", "md")',
      'root_0 = Choice("Second?", [{id: "b", label: "Beta"}], "Send second")',
      'form = Form("Routing", [{name: "componentKey", label: "Custom routing", type: "text", def: "user-value"}])',
    ].join('\n');

    const [block, setBlock] = createSignal<GenUiBlockState>({
      blockId: 'openui-blk-1',
      turnId: TURN_ID,
      threadId: THREAD_ID,
      sourceTier: 'frontier-spec' as UiCapabilityTier,
      root: null,
      elements: {},
      state: { openuiSource },
      isComplete: true,
      status: 'ready',
    });

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<GenUiBlockPayload>
          id="host-openui-1"
          kind="genui-block"
          registry={registry}
          payload={{
            block: block(),
            turnActive: true,
            onSubmit: async (value) => {
              submitted.push(value);
              const { componentKey } = value as { componentKey: string };
              setBlock((previous) => ({
                ...previous,
                childSubmissions: {
                  ...previous.childSubmissions,
                  [componentKey]: { status: 'submitted', submittedValue: value },
                },
              }));
            },
            onLocalPatch: () => undefined,
          }}
        />
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(view.getByLabelText('Alpha'));
    fireEvent.click(view.getByRole('button', { name: 'Send first' }));
    expect(view.getByText(/Selected: Alpha/i)).toBeTruthy();
    fireEvent.click(view.getByLabelText('Beta'));
    fireEvent.click(view.getByRole('button', { name: 'Send second' }));
    expect(view.getByText(/Selected: Beta/i)).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Submit' }));
    expect(submitted).toEqual([
      { choiceId: 'a', componentKey: expect.any(String) },
      { choiceId: 'b', componentKey: expect.any(String) },
      { values: { componentKey: 'user-value' }, componentKey: expect.any(String) },
    ]);
    expect((submitted[0] as { componentKey: string }).componentKey).not.toBe(
      (submitted[1] as { componentKey: string }).componentKey,
    );
  });

  test('usagiiOpenUiLibrary registers all 23 GenUI primitives, reactive controls, and layout wrappers', () => {
    const names = Object.keys(usagiiOpenUiLibrary.components).sort();
    expect(names).toEqual([
      'ActionButton',
      'ArchitectureStack',
      'Card',
      'Chart',
      'Choice',
      'CodeSnippet',
      'Diagram',
      'Form',
      'Grid',
      'InfoCardGrid',
      'KeyValueCard',
      'MediaCards',
      'MetricBars',
      'PagedPrompt',
      'SecretInput',
      'Slider',
      'Stack',
      'StatRow',
      'StatusCards',
      'Steps',
      'Table',
      'Tabs',
      'Toggle',
    ]);
  });

  test('supports live two-way reactive($var) Slider/Toggle bindings and ActionPlan (@Set, @Reset, @ToAssistant) without LLM round-trips', async () => {
    const actions: OpenUiActionPayload[] = [];
    const i18n = createI18n('en');

    const program = [
      '$seats = 10',
      '$annual = false',
      'root = Stack([s, t, stats, presetBtn, resetBtn, askBtn], "vertical", "md")',
      's = Slider("Team seats", $seats, 1, 100, 1, "seats")',
      't = Toggle("Annual billing", $annual)',
      'stats = StatRow("Cost", [{value: "$" + ($annual ? $seats * 16 : $seats * 20) + "/mo", label: "Monthly"}])',
      'presetBtn = ActionButton("Preset 50", @Set($seats, 50), "secondary")',
      'resetBtn = ActionButton("Reset", @Reset($seats, $annual), "ghost")',
      'askBtn = ActionButton("Ask", Action([@Set($seats, 25), @ToAssistant("Quote for 25 seats")]), "primary")',
    ].join('\n');

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <OpenUiRenderer
          library={usagiiOpenUiLibrary}
          streamText={program}
          isStreaming={false}
          onAction={(payload) => actions.push(payload)}
        />
      </PrimitiveI18nProvider>
    ));

    // Initial computed StatRow: 10 * 20 = $200/mo
    const slider = view.getByRole('slider', { name: 'Team seats' });
    const toggle = view.getByRole('switch', { name: 'Annual billing' });
    expect(view.getByText('$200/mo')).toBeTruthy();
    expect(slider.getAttribute('aria-valuenow')).toBe('10');
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    // PageUp Slider by +10 (10 -> 20) -> $400/mo live and slider value reflects 20
    fireEvent.keyDown(slider, { key: 'PageUp' });
    expect(view.getByText('$400/mo')).toBeTruthy();
    expect(slider.getAttribute('aria-valuenow')).toBe('20');

    // Toggle Annual billing on -> 20 * 16 = $320/mo live and switch reflects true
    fireEvent.click(toggle);
    expect(view.getByText('$320/mo')).toBeTruthy();
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    // Click @Set($seats, 50) -> 50 * 16 = $800/mo live and slider updates to 50
    fireEvent.click(view.getByRole('button', { name: 'Preset 50' }));
    expect(view.getByText('$800/mo')).toBeTruthy();
    expect(slider.getAttribute('aria-valuenow')).toBe('50');

    // Click @Reset($seats, $annual) -> back to 10 & false ($200/mo) and both controls reset
    fireEvent.click(view.getByRole('button', { name: 'Reset' }));
    expect(view.getByText('$200/mo')).toBeTruthy();
    expect(slider.getAttribute('aria-valuenow')).toBe('10');
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    // Click Action([@Set($seats, 25), @ToAssistant(...)]) -> updates $seats to 25 ($500/mo) and dispatches continue_conversation
    fireEvent.click(view.getByRole('button', { name: 'Ask' }));
    await waitFor(() => {
      expect(view.getByText('$500/mo')).toBeTruthy();
      expect(slider.getAttribute('aria-valuenow')).toBe('25');
      expect(actions).toEqual([
        {
          actionName: 'continue_conversation',
          sourceComponentId: 'askBtn',
          context: { message: 'Quote for 25 seats' },
        },
      ]);
    });
  });

  test('dispatches registered custom_action steps using step.name and step.params', async () => {
    const actions: OpenUiActionPayload[] = [];
    const customBtn = defineComponent({
      name: 'CustomBtn',
      description: 'Triggers a custom ActionPlan',
      props: z.object({ label: z.string() }),
      component: (ctx) => (
        <button
          type="button"
          data-testid="custom-act-btn"
          onClick={() => {
            void ctx.triggerAction(ctx.props.label, {
              steps: [{ type: 'custom_action', name: 'export_csv', params: { format: 'tsv' } }],
            });
          }}
        >
          {ctx.props.label}
        </button>
      ),
    });

    const lib = defineLibrary({ components: [customBtn] });
    const view = render(() => (
      <OpenUiRenderer
        library={lib}
        streamText={'root = CustomBtn("Export")'}
        isStreaming={false}
        onAction={(payload) => actions.push(payload)}
      />
    ));

    fireEvent.click(view.getByTestId('custom-act-btn'));
    await waitFor(() => {
      expect(actions).toEqual([
        {
          actionName: 'export_csv',
          sourceComponentId: 'root',
          context: { format: 'tsv' },
        },
      ]);
    });
  });

  test('renders Slice 4 StatRow + Chart via OpenUiRenderer and wires Quote-to-Composer', () => {
    const quoted: Array<{ blockId: string; kind: string; title: string }> = [];
    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registry);

    const openuiSource = [
      'root = Stack([stats, chart], "vertical", "md")',
      'stats = StatRow("Q1 Metrics", [{value: "$7.3M", label: "Spend", delta: "+4.8%", deltaDir: "up"}])',
      'chart = Chart("Monthly", "bar", ["Jan", "Feb"], [{name: "Revenue", values: [12, 18]}])',
    ].join('\n');

    const block: GenUiBlockState = {
      blockId: 'openui-blk-slice4',
      turnId: TURN_ID,
      threadId: THREAD_ID,
      sourceTier: 'frontier-spec' as UiCapabilityTier,
      root: null,
      elements: {},
      state: { openuiSource },
      isComplete: true,
      status: 'ready',
    };

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<GenUiBlockPayload>
          id="host-openui-slice4"
          kind="genui-block"
          registry={registry}
          payload={{
            block,
            turnActive: true,
            onSubmit: async () => undefined,
            onLocalPatch: () => undefined,
            onQuote: (req) =>
              quoted.push({ blockId: req.blockId, kind: req.kind, title: req.title }),
          }}
        />
      </PrimitiveI18nProvider>
    ));

    expect(view.getByText('$7.3M')).toBeTruthy();
    expect(view.getByText('Monthly')).toBeTruthy();
    const quoteButtons = view.getAllByRole('button', { name: /quote/i });
    expect(quoteButtons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(quoteButtons[0] as HTMLButtonElement);
    expect(quoted).toEqual([
      { blockId: 'openui-blk-slice4', kind: 'StatRow', title: 'Q1 Metrics' },
    ]);
  });

  test('updates streamed $variable defaults when a partial token finishes ($count = 1 -> $count = 12)', () => {
    const Counter = defineComponent({
      name: 'Counter',
      description: 'Displays count',
      props: z.object({ value: z.number() }),
      component: (ctx) => <span data-testid="counter-val">{String(ctx.props.value)}</span>,
    });
    const lib = defineLibrary({ components: [Counter], root: 'Counter' });

    const [text, setText] = createSignal('$count = 1\nroot = Counter($count)');
    const [streaming, setStreaming] = createSignal(true);

    const view = render(() => (
      <OpenUiRenderer library={lib} streamText={text()} isStreaming={streaming()} />
    ));

    expect(view.getByTestId('counter-val').textContent).toBe('1');

    setText('$count = 12\nroot = Counter($count)');
    setStreaming(false);

    expect(view.getByTestId('counter-val').textContent).toBe('12');
  });
});
