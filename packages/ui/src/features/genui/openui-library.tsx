/**
 * @primitive Usagii OpenUI GenUI Library
 * @invariants
 * - Binds Usagii's premade `--ura-*` SolidJS GenUI primitives (`Choice`, `Form`, `Table`, `Tabs`,
 *   `Diagram`, `KeyValueCard`) plus layout wrappers (`Stack`, `Grid`, `Card`) into a single
 *   `@openuidev/lang-core` library via `openui-solid`'s `defineComponent` / `defineLibrary`.
 * - Zero layout chrome (`position: fixed`, custom modal backdrops, resize handles, or raw literals);
 *   uses `cn()` and canonical `--ura-*` classes/tokens only.
 * - Interactive actions (`Choice`, `Form`) dispatch structured payloads via `dispatchAction` so
 *   `<GenUiBlock />` emits `ui_interaction_submit` back to the active harness.
 * @consumers `<GenUiBlock />`, `packages/ui/test/openui-solid.test.tsx`
 */
import type { JsonPatchOp, UiActionRejectionCode } from '@usagii/shared';
import { createContext, type JSX, Show, useContext } from 'solid-js';
import { z } from 'zod';
import { cn } from '../../lib/cn';
import type { GenUiBlockStatus } from '../../lib/genui-store';
import {
  defineComponent,
  defineLibrary,
  type SolidLibrary,
} from '../../primitives/genui/openui-solid';
import { GenUiChoice } from './GenUiChoice';
import { GenUiDiagram } from './GenUiDiagram';
import { GenUiForm } from './GenUiForm';
import { GenUiKeyValueCard } from './GenUiKeyValueCard';
import { GenUiTable } from './GenUiTable';
import { GenUiTabs } from './GenUiTabs';

/** Optional host context supplied by `<GenUiBlock />` for interactive block settlement & local patches. */
export interface GenUiOpenUiHostContextValue {
  readonly status: () => GenUiBlockStatus;
  readonly submittedValue: () => unknown;
  readonly rejectionCode: () => UiActionRejectionCode | undefined;
  readonly turnActive: () => boolean;
  readonly blockState: () => Readonly<Record<string, unknown>>;
}

const DEFAULT_HOST_CONTEXT: GenUiOpenUiHostContextValue = {
  status: () => 'ready',
  submittedValue: () => undefined,
  rejectionCode: () => undefined,
  turnActive: () => true,
  blockState: () => ({}),
};

export const GenUiOpenUiHostContext =
  createContext<GenUiOpenUiHostContextValue>(DEFAULT_HOST_CONTEXT);

const ChoiceOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  desc: z.string().optional(),
});

const FormFieldSchema = z.object({
  name: z.string(),
  label: z.string(),
  type: z.enum(['text', 'number', 'select', 'boolean']),
  def: z.unknown().optional(),
  opts: z.array(z.string()).optional(),
});

const TabItemSchema = z.object({
  label: z.string(),
  body: z.string(),
});

const KeyValueItemSchema = z.object({
  k: z.string(),
  v: z.string(),
});

const GAP_CLASSES: Readonly<Record<'sm' | 'md' | 'lg', string>> = {
  sm: 'gap-2',
  md: 'gap-3',
  lg: 'gap-4',
};

const GRID_COL_CLASSES: Readonly<Record<1 | 2 | 3, string>> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
};

export const OpenUiChoiceComponent = defineComponent({
  name: 'Choice',
  description: 'Interactive single-select choice card that submits the chosen option ID.',
  props: z.object({
    q: z.string(),
    opts: z.array(ChoiceOptionSchema),
    submitLabel: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiChoice
        question={ctx.props.q ?? ''}
        options={Array.isArray(ctx.props.opts) ? ctx.props.opts : []}
        submitLabel={ctx.props.submitLabel}
        status={host.status()}
        submittedValue={host.submittedValue()}
        rejectionCode={host.rejectionCode()}
        turnActive={host.turnActive()}
        onSubmit={async (value) => {
          ctx.dispatchAction('submit', { component: 'Choice', value });
        }}
      />
    );
  },
});

export const OpenUiFormComponent = defineComponent({
  name: 'Form',
  description:
    'Interactive structured input form supporting text, number, select, and boolean fields.',
  props: z.object({
    title: z.string(),
    fields: z.array(FormFieldSchema),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiForm
        title={ctx.props.title ?? ''}
        fields={Array.isArray(ctx.props.fields) ? ctx.props.fields : []}
        status={host.status()}
        submittedValue={host.submittedValue()}
        rejectionCode={host.rejectionCode()}
        turnActive={host.turnActive()}
        onSubmit={async (values) => {
          ctx.dispatchAction('submit', { component: 'Form', value: values });
        }}
      />
    );
  },
});

export const OpenUiTableComponent = defineComponent({
  name: 'Table',
  description: 'Sortable structured data table rendered with Usagii DataTable.',
  props: z.object({
    cols: z.array(z.string()),
    rows: z.array(z.array(z.string())),
    sortable: z.boolean().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiTable
        cols={Array.isArray(ctx.props.cols) ? ctx.props.cols : []}
        rows={Array.isArray(ctx.props.rows) ? ctx.props.rows : []}
        sortable={ctx.props.sortable}
        blockState={host.blockState()}
        onLocalPatch={(patches: readonly JsonPatchOp[]) => {
          ctx.dispatchAction('local_patch', { component: 'Table', patches });
        }}
      />
    );
  },
});

export const OpenUiTabsComponent = defineComponent({
  name: 'Tabs',
  description: 'Compact tabbed markdown panels with local active-tab state.',
  props: z.object({
    items: z.array(TabItemSchema),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiTabs
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        blockState={host.blockState()}
        onLocalPatch={(patches: readonly JsonPatchOp[]) => {
          ctx.dispatchAction('local_patch', { component: 'Tabs', patches });
        }}
      />
    );
  },
});

export const OpenUiDiagramComponent = defineComponent({
  name: 'Diagram',
  description: 'Synchronous themed SVG diagram (flowchart, sequence, or er) rendered via Pele.',
  props: z.object({
    kind: z.enum(['flowchart', 'sequence', 'er']),
    code: z.string(),
  }),
  component: (ctx): JSX.Element => (
    <GenUiDiagram kind={ctx.props.kind ?? 'flowchart'} code={ctx.props.code ?? ''} />
  ),
});

export const OpenUiKeyValueCardComponent = defineComponent({
  name: 'KeyValueCard',
  description: 'Compact key-value summary card with copy action.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(KeyValueItemSchema),
  }),
  component: (ctx): JSX.Element => (
    <GenUiKeyValueCard
      title={ctx.props.title}
      items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
    />
  ),
});

export const OpenUiStackComponent = defineComponent({
  name: 'Stack',
  description: 'Vertical or horizontal flex stack grouping child GenUI components.',
  props: z.object({
    children: z.array(z.any()),
    direction: z.enum(['vertical', 'horizontal']).optional(),
    gap: z.enum(['sm', 'md', 'lg']).optional(),
  }),
  component: (ctx): JSX.Element => {
    const isRow = () => ctx.props.direction === 'horizontal';
    const gapClass = () => GAP_CLASSES[ctx.props.gap ?? 'md'];
    return (
      <div
        data-openui-stack={ctx.props.direction ?? 'vertical'}
        class={cn('flex', isRow() ? 'flex-row flex-wrap items-start' : 'flex-col', gapClass())}
      >
        {ctx.renderNode(ctx.props.children)}
      </div>
    );
  },
});

export const OpenUiGridComponent = defineComponent({
  name: 'Grid',
  description: 'Multi-column responsive grid arranging child GenUI components.',
  props: z.object({
    children: z.array(z.any()),
    columns: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    gap: z.enum(['sm', 'md', 'lg']).optional(),
  }),
  component: (ctx): JSX.Element => {
    const colClass = () => GRID_COL_CLASSES[ctx.props.columns ?? 2];
    const gapClass = () => GAP_CLASSES[ctx.props.gap ?? 'md'];
    return (
      <div
        data-openui-grid={String(ctx.props.columns ?? 2)}
        class={cn('grid', colClass(), gapClass())}
      >
        {ctx.renderNode(ctx.props.children)}
      </div>
    );
  },
});

export const OpenUiCardComponent = defineComponent({
  name: 'Card',
  description: 'Elevated `--ura-*` surface card wrapping titled child GenUI components.',
  props: z.object({
    title: z.string().optional(),
    children: z.array(z.any()),
  }),
  component: (ctx): JSX.Element => (
    <section data-openui-card="true" class={cn('ura-genui-surface', 'flex flex-col gap-3')}>
      <Show when={ctx.props.title}>
        {(title) => (
          <div class="ura-genui-header">
            <span class="ura-genui-title">{title()}</span>
          </div>
        )}
      </Show>
      <div class="flex flex-col gap-3">{ctx.renderNode(ctx.props.children)}</div>
    </section>
  ),
});

/** Canonical Usagii OpenUI Lang component library bound to premade `--ura-*` SolidJS primitives. */
export const usagiiOpenUiLibrary: SolidLibrary = defineLibrary({
  id: 'usagii-genui',
  components: [
    OpenUiChoiceComponent,
    OpenUiFormComponent,
    OpenUiTableComponent,
    OpenUiTabsComponent,
    OpenUiDiagramComponent,
    OpenUiKeyValueCardComponent,
    OpenUiStackComponent,
    OpenUiGridComponent,
    OpenUiCardComponent,
  ],
});
