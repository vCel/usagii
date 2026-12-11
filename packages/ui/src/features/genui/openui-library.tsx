/**
 * @primitive Usagii OpenUI GenUI Library
 * @invariants
 * - Binds Usagii's embedded `--ura-*` SolidJS GenUI components (`Choice`, `Form`, `Table`, `Tabs`,
 *   `Diagram`, `KeyValueCard`, `ArchitectureStack`, `Steps`, `MetricBars`, `StatusCards`,
 *   `SecretInput`, `PagedPrompt`, `StatRow`, `Chart`, `InfoCardGrid`, `MediaCards`, `CodeSnippet`)
 *   plus layout wrappers (`Stack`, `Grid`, `Card`) into a single `@openuidev/lang-core` library
 *   via `openui-solid`'s `defineComponent` / `defineLibrary`.
 * - Zero layout chrome (`position: fixed`, custom modal backdrops, resize handles, or raw literals);
 *   uses `cn()`, `<EmbeddedSection />`, and canonical `--ura-*` classes/tokens only.
 * - Interactive actions (`Choice`, `Form`, `SecretInput`, `PagedPrompt`) dispatch structured
 *   payloads via `dispatchAction` so `<GenUiBlock />` emits `ui_interaction_submit` back to the
 *   active harness.
 * @consumers `<GenUiBlock />`, `packages/ui/test/openui-solid.test.tsx`
 */

import type { JSX } from '@solidjs/web';
import type { JsonPatchOp, UiActionRejectionCode } from '@usagii/shared';
import { createContext, Show, useContext } from 'solid-js';
import { z } from 'zod';
import { Button, Switch } from '../../components/primitives';
import { cn } from '../../lib/cn';
import type { GenUiBlockStatus } from '../../lib/genui-store';
import { RangeSlider } from '../../primitives/controls/RangeSlider';
import {
  action,
  defineComponent,
  defineLibrary,
  reactive,
  type SolidLibrary,
} from '../../primitives/genui/openui-solid';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { GenUiArchitectureStack } from './GenUiArchitectureStack';
import { GenUiChart } from './GenUiChart';
import { GenUiChoice } from './GenUiChoice';
import { GenUiCodeSnippet } from './GenUiCodeSnippet';
import { GenUiDiagram } from './GenUiDiagram';
import { GenUiForm } from './GenUiForm';
import { GenUiInfoCardGrid } from './GenUiInfoCardGrid';
import { GenUiKeyValueCard } from './GenUiKeyValueCard';
import { GenUiMediaCards } from './GenUiMediaCards';
import { GenUiMetricBars } from './GenUiMetricBars';
import { GenUiPagedPrompt } from './GenUiPagedPrompt';
import { GenUiSecretInput } from './GenUiSecretInput';
import { GenUiStatRow } from './GenUiStatRow';
import { GenUiStatusCards } from './GenUiStatusCards';
import { GenUiSteps } from './GenUiSteps';
import { GenUiTable } from './GenUiTable';
import { GenUiTabs } from './GenUiTabs';

/** Optional host context supplied by `<GenUiBlock />` for interactive block settlement, local patches, and quoting. */
export interface GenUiOpenUiHostContextValue {
  readonly status: () => GenUiBlockStatus;
  readonly submittedValue: () => unknown;
  readonly rejectionCode: () => UiActionRejectionCode | undefined;
  readonly childStatus?: (scopeKey: string | null) => GenUiBlockStatus;
  readonly childSubmittedValue?: (scopeKey: string | null) => unknown;
  readonly childRejectionCode?: (scopeKey: string | null) => UiActionRejectionCode | undefined;
  readonly turnActive: () => boolean;
  readonly blockState: () => Readonly<Record<string, unknown>>;
  readonly makeQuoteHandler?: (
    kind: string,
    title: string,
  ) => ((anchorEl: HTMLButtonElement) => void) | undefined;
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

const VisualToneSchema = z.enum(['neutral', 'accent', 'info', 'success', 'warning', 'error']);

const ChoiceOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  desc: z.string().optional(),
});

const FormFieldSchema = z.object({
  name: z.string(),
  label: z.string(),
  type: z.enum([
    'text',
    'textarea',
    'number',
    'stepper',
    'range',
    'select',
    'segmented',
    'boolean',
    'checkbox',
    'date',
    'color',
  ]),
  def: z.unknown().optional(),
  opts: z.array(z.string()).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  unit: z.string().optional(),
  placeholder: z.string().optional(),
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
  description:
    'Interactive single-select, multi-select, or card-grid choice that submits the chosen option ID(s).',
  props: z.object({
    q: z.string(),
    opts: z.array(ChoiceOptionSchema),
    submitLabel: z.string().optional(),
    multiple: z.boolean().optional(),
    layout: z.enum(['list', 'cards']).optional(),
    allowCustomAnswer: z.boolean().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    return (
      <GenUiChoice
        question={ctx.props.q ?? ''}
        options={Array.isArray(ctx.props.opts) ? ctx.props.opts : []}
        submitLabel={ctx.props.submitLabel}
        multiple={ctx.props.multiple}
        layout={ctx.props.layout}
        allowCustomAnswer={ctx.props.allowCustomAnswer}
        status={host.childStatus ? host.childStatus(scopeKey) : host.status()}
        submittedValue={
          host.childSubmittedValue ? host.childSubmittedValue(scopeKey) : host.submittedValue()
        }
        rejectionCode={
          host.childRejectionCode ? host.childRejectionCode(scopeKey) : host.rejectionCode()
        }
        turnActive={host.turnActive()}
        onSubmit={async (value) => {
          const payloadValue =
            scopeKey && typeof value === 'object' && value !== null && !Array.isArray(value)
              ? { ...(value as Record<string, unknown>), componentKey: scopeKey }
              : value;
          ctx.dispatchAction('submit', { component: 'Choice', value: payloadValue });
        }}
        onQuote={host.makeQuoteHandler?.('Choice', ctx.props.q ?? 'Choice')}
      />
    );
  },
});

export const OpenUiFormComponent = defineComponent({
  name: 'Form',
  description:
    'Interactive structured input form supporting text, textarea, number, stepper, range, select, segmented, boolean, checkbox, date, and color fields.',
  props: z.object({
    title: z.string(),
    fields: z.array(FormFieldSchema),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    return (
      <GenUiForm
        wrapValues
        title={ctx.props.title ?? ''}
        fields={Array.isArray(ctx.props.fields) ? ctx.props.fields : []}
        status={host.childStatus ? host.childStatus(scopeKey) : host.status()}
        submittedValue={
          host.childSubmittedValue ? host.childSubmittedValue(scopeKey) : host.submittedValue()
        }
        rejectionCode={
          host.childRejectionCode ? host.childRejectionCode(scopeKey) : host.rejectionCode()
        }
        turnActive={host.turnActive()}
        onSubmit={async (values) => {
          const payloadValue =
            scopeKey && typeof values === 'object' && values !== null && !Array.isArray(values)
              ? { ...(values as Record<string, unknown>), componentKey: scopeKey }
              : values;
          ctx.dispatchAction('submit', { component: 'Form', value: payloadValue });
        }}
        onQuote={host.makeQuoteHandler?.('Form', ctx.props.title ?? 'Form')}
      />
    );
  },
});

function openUiScopeKey(componentId?: string, statementId?: string): string | null {
  const raw = componentId ?? statementId;
  if (!raw) return null;
  // Escape the escape marker and the state-key separator as well as punctuation.
  return raw.replace(
    /[^a-zA-Z0-9]/g,
    (char) => `-${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function scopedBlockState(
  state: Readonly<Record<string, unknown>>,
  scopeKey: string | null,
): Readonly<Record<string, unknown>> {
  if (!scopeKey) return state;
  const prefix = `c_${scopeKey}_`;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(state)) {
    if (k.startsWith(prefix)) {
      out[k.slice(prefix.length)] = v;
    }
  }
  return out;
}

function scopeLocalPatches(
  patches: readonly JsonPatchOp[],
  scopeKey: string | null,
): readonly JsonPatchOp[] {
  if (!scopeKey) return patches;
  const prefix = `c_${scopeKey}_`;
  return patches.map((op) => {
    if (op.path.startsWith('/state/') && !op.path.startsWith(`/state/${prefix}`)) {
      const rest = op.path.slice('/state/'.length);
      return { ...op, path: `/state/${prefix}${rest}` };
    }
    return op;
  });
}

export const OpenUiTableComponent = defineComponent({
  name: 'Table',
  description:
    'Sortable, optionally paginated structured data table rendered with Usagii DataTable.',
  props: z.object({
    cols: z.array(z.string()),
    rows: z.array(z.array(z.string())),
    sortable: z.boolean().optional(),
    title: z.string().optional(),
    pageSize: z.number().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    return (
      <GenUiTable
        title={ctx.props.title}
        cols={Array.isArray(ctx.props.cols) ? ctx.props.cols : []}
        rows={Array.isArray(ctx.props.rows) ? ctx.props.rows : []}
        sortable={ctx.props.sortable}
        pageSize={ctx.props.pageSize}
        blockState={scopedBlockState(host.blockState(), scopeKey)}
        onLocalPatch={(patches: readonly JsonPatchOp[]) => {
          ctx.dispatchAction('local_patch', {
            component: 'Table',
            patches: scopeLocalPatches(patches, scopeKey),
          });
        }}
        onQuote={host.makeQuoteHandler?.('Table', ctx.props.title ?? 'Table')}
      />
    );
  },
});

export const OpenUiTabsComponent = defineComponent({
  name: 'Tabs',
  description: 'Quiet hairline-underlined tabbed markdown panels with local active-tab state.',
  props: z.object({
    items: z.array(TabItemSchema),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    const items = () => (Array.isArray(ctx.props.items) ? ctx.props.items : []);
    return (
      <GenUiTabs
        items={items()}
        blockState={scopedBlockState(host.blockState(), scopeKey)}
        onLocalPatch={(patches: readonly JsonPatchOp[]) => {
          ctx.dispatchAction('local_patch', {
            component: 'Tabs',
            patches: scopeLocalPatches(patches, scopeKey),
          });
        }}
        onQuote={host.makeQuoteHandler?.('Tabs', items()[0]?.label ?? 'Tabs')}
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
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const kind = () => ctx.props.kind ?? 'flowchart';
    return (
      <GenUiDiagram
        kind={kind()}
        code={ctx.props.code ?? ''}
        onQuote={host.makeQuoteHandler?.('Diagram', `${kind()} diagram`)}
      />
    );
  },
});

export const OpenUiKeyValueCardComponent = defineComponent({
  name: 'KeyValueCard',
  description: 'Embedded key-value summary list with copy action.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(KeyValueItemSchema),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiKeyValueCard
        title={ctx.props.title}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        onQuote={host.makeQuoteHandler?.('KeyValueCard', ctx.props.title ?? 'Key-Value Summary')}
      />
    );
  },
});

export const OpenUiArchitectureStackComponent = defineComponent({
  name: 'ArchitectureStack',
  description: 'Layered system architecture diagram with columns, chips, and connectors.',
  props: z.object({
    title: z.string().optional(),
    layers: z.array(
      z.object({
        title: z.string(),
        subtitle: z.string().optional(),
        tone: VisualToneSchema.optional(),
        chips: z.array(z.string()).optional(),
        bullets: z.array(z.string()).optional(),
        columns: z
          .array(
            z.object({
              title: z.string(),
              subtitle: z.string().optional(),
              tone: VisualToneSchema.optional(),
            }),
          )
          .optional(),
        connector: z.enum(['down', 'both', 'none']).optional(),
      }),
    ),
    caption: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiArchitectureStack
        title={ctx.props.title}
        layers={Array.isArray(ctx.props.layers) ? ctx.props.layers : []}
        caption={ctx.props.caption}
        onQuote={host.makeQuoteHandler?.('ArchitectureStack', ctx.props.title ?? 'Architecture')}
      />
    );
  },
});

export const OpenUiStepsComponent = defineComponent({
  name: 'Steps',
  description: 'Numbered vertical step timeline with optional badges and tones.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(
      z.object({
        title: z.string(),
        description: z.string().optional(),
        badge: z.string().optional(),
        tone: VisualToneSchema.optional(),
      }),
    ),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiSteps
        title={ctx.props.title}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        onQuote={host.makeQuoteHandler?.('Steps', ctx.props.title ?? 'Steps')}
      />
    );
  },
});

export const OpenUiMetricBarsComponent = defineComponent({
  name: 'MetricBars',
  description: 'Horizontal percentage metric bars with optional display labels and caption.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(
      z.object({
        label: z.string(),
        value: z.number(),
        display: z.string().optional(),
        tone: VisualToneSchema.optional(),
      }),
    ),
    caption: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiMetricBars
        title={ctx.props.title}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        caption={ctx.props.caption}
        onQuote={host.makeQuoteHandler?.('MetricBars', ctx.props.title ?? 'Metrics')}
      />
    );
  },
});

export const OpenUiStatusCardsComponent = defineComponent({
  name: 'StatusCards',
  description: 'Responsive grid of status summary cards with optional bullets and links.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(
      z.object({
        title: z.string(),
        badge: z.string().optional(),
        tone: VisualToneSchema.optional(),
        description: z.string().optional(),
        bullets: z.array(z.string()).optional(),
        linkLabel: z.string().optional(),
        linkUrl: z.string().optional(),
      }),
    ),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiStatusCards
        title={ctx.props.title}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        onQuote={host.makeQuoteHandler?.('StatusCards', ctx.props.title ?? 'Status')}
      />
    );
  },
});

export const OpenUiSecretInputComponent = defineComponent({
  name: 'SecretInput',
  description: 'Ephemeral masked credential/API key prompt scrubbed immediately after submission.',
  props: z.object({
    title: z.string(),
    envVar: z.string().optional(),
    description: z.string().optional(),
    placeholder: z.string().optional(),
    submitLabel: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    return (
      <GenUiSecretInput
        title={ctx.props.title ?? ''}
        envVar={ctx.props.envVar}
        description={ctx.props.description}
        submitLabel={ctx.props.submitLabel}
        status={host.childStatus ? host.childStatus(scopeKey) : host.status()}
        submittedValue={
          host.childSubmittedValue ? host.childSubmittedValue(scopeKey) : host.submittedValue()
        }
        rejectionCode={
          host.childRejectionCode ? host.childRejectionCode(scopeKey) : host.rejectionCode()
        }
        turnActive={host.turnActive()}
        onSubmit={async (value) => {
          const payloadValue =
            scopeKey && typeof value === 'object' && value !== null && !Array.isArray(value)
              ? { ...(value as Record<string, unknown>), componentKey: scopeKey }
              : value;
          ctx.dispatchAction('submit', { component: 'SecretInput', value: payloadValue });
        }}
        onQuote={host.makeQuoteHandler?.('SecretInput', ctx.props.title ?? 'Secret')}
      />
    );
  },
});

export const OpenUiPagedPromptComponent = defineComponent({
  name: 'PagedPrompt',
  description: 'Multi-step wizard prompt for structured Q&A or grill sessions.',
  props: z
    .object({
      title: z.string(),
      pages: z.array(
        z.object({
          id: z.string(),
          question: z.string(),
          kind: z.enum(['choice', 'multi-choice', 'text']),
          opts: z.array(ChoiceOptionSchema).optional(),
          placeholder: z.string().optional(),
        }),
      ),
    })
    .superRefine((val, ctx) => {
      const seen = new Set<string>();
      for (let i = 0; i < val.pages.length; i += 1) {
        const pageId = val.pages[i]?.id;
        if (pageId === undefined) continue;
        if (seen.has(pageId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['pages', i, 'id'],
            message: `Duplicate page id "${pageId}"`,
          });
        } else {
          seen.add(pageId);
        }
      }
    }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    const rawPages = () => (Array.isArray(ctx.props.pages) ? ctx.props.pages : []);
    const hasDuplicatePageIds = (): boolean => {
      const seenIds = new Set<string>();
      for (const p of rawPages()) {
        if (seenIds.has(p.id)) return true;
        seenIds.add(p.id);
      }
      return false;
    };
    return (
      <Show
        when={!hasDuplicatePageIds()}
        fallback={
          <EmbeddedSection title={ctx.props.title ?? 'Prompt'}>
            <p class="text-caption text-safety-error-fg m-0" role="alert">
              Invalid prompt: page IDs must be unique.
            </p>
          </EmbeddedSection>
        }
      >
        <GenUiPagedPrompt
          title={ctx.props.title ?? ''}
          pages={rawPages()}
          status={host.childStatus ? host.childStatus(scopeKey) : host.status()}
          submittedValue={
            host.childSubmittedValue ? host.childSubmittedValue(scopeKey) : host.submittedValue()
          }
          rejectionCode={
            host.childRejectionCode ? host.childRejectionCode(scopeKey) : host.rejectionCode()
          }
          turnActive={host.turnActive()}
          onSubmit={async (value) => {
            const payloadValue =
              scopeKey && typeof value === 'object' && value !== null && !Array.isArray(value)
                ? { ...(value as Record<string, unknown>), componentKey: scopeKey }
                : value;
            ctx.dispatchAction('submit', { component: 'PagedPrompt', value: payloadValue });
          }}
          onQuote={host.makeQuoteHandler?.('PagedPrompt', ctx.props.title ?? 'Prompt')}
        />
      </Show>
    );
  },
});

export const OpenUiStatRowComponent = defineComponent({
  name: 'StatRow',
  description: 'Horizontal KPI stat strip with optional trend deltas.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(
      z.object({
        value: z.string(),
        label: z.string(),
        delta: z.string().optional(),
        deltaDir: z.enum(['up', 'down', 'flat']).optional(),
      }),
    ),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiStatRow
        title={ctx.props.title}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        onQuote={host.makeQuoteHandler?.('StatRow', ctx.props.title ?? 'Summary')}
      />
    );
  },
});

export const OpenUiChartComponent = defineComponent({
  name: 'Chart',
  description: 'Pure-SVG bar, line, donut, or radar chart with interactive hover readout.',
  props: z
    .object({
      title: z.string().optional(),
      kind: z.enum(['bar', 'line', 'donut', 'radar']),
      labels: z.array(z.string()),
      series: z.array(
        z.object({
          name: z.string(),
          values: z.array(z.number()),
          tone: VisualToneSchema.optional(),
        }),
      ),
      caption: z.string().optional(),
    })
    .superRefine((val, ctx) => {
      if (val.kind !== 'donut' && val.kind !== 'radar') return;
      for (let sIdx = 0; sIdx < val.series.length; sIdx += 1) {
        const series = val.series[sIdx];
        if (!series) continue;
        for (let vIdx = 0; vIdx < series.values.length; vIdx += 1) {
          const v = series.values[vIdx];
          if (v !== undefined && v < 0) {
            ctx.addIssue({
              code: 'custom',
              path: ['series', sIdx, 'values', vIdx],
              message: `${val.kind} charts require non-negative values`,
            });
          }
        }
      }
    }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const kind = () => ctx.props.kind ?? 'bar';
    return (
      <GenUiChart
        title={ctx.props.title}
        kind={kind()}
        labels={Array.isArray(ctx.props.labels) ? ctx.props.labels : []}
        series={Array.isArray(ctx.props.series) ? ctx.props.series : []}
        caption={ctx.props.caption}
        onQuote={host.makeQuoteHandler?.('Chart', ctx.props.title ?? `${kind()} chart`)}
      />
    );
  },
});

export const OpenUiInfoCardGridComponent = defineComponent({
  name: 'InfoCardGrid',
  description: 'Compact 2–3 column structured information cards with optional summary chips.',
  props: z.object({
    title: z.string().optional(),
    subtitle: z.string().optional(),
    chips: z.array(z.string()).optional(),
    items: z.array(
      z.object({
        title: z.string(),
        subtitle: z.string().optional(),
        metric: z.string().optional(),
        metricContext: z.string().optional(),
        tone: VisualToneSchema.optional(),
      }),
    ),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiInfoCardGrid
        title={ctx.props.title}
        subtitle={ctx.props.subtitle}
        chips={ctx.props.chips}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        onQuote={host.makeQuoteHandler?.('InfoCardGrid', ctx.props.title ?? 'Snapshot')}
      />
    );
  },
});

export const OpenUiMediaCardsComponent = defineComponent({
  name: 'MediaCards',
  description:
    'Composable media card gallery (overlay, split, or compact) with CSP-safe image sources.',
  props: z.object({
    title: z.string().optional(),
    subtitle: z.string().optional(),
    layout: z.enum(['carousel', 'stack', 'grid']).optional(),
    items: z.array(
      z.object({
        variant: z.enum(['overlay', 'split', 'compact']).optional(),
        src: z.string().optional(),
        alt: z.string().optional(),
        title: z.string(),
        subtitle: z.string().optional(),
        badge: z.string().optional(),
        chips: z.array(z.string()).optional(),
        href: z.string().optional(),
      }),
    ),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiMediaCards
        title={ctx.props.title}
        subtitle={ctx.props.subtitle}
        layout={ctx.props.layout}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        onQuote={host.makeQuoteHandler?.('MediaCards', ctx.props.title ?? 'Media')}
      />
    );
  },
});

export const OpenUiCodeSnippetComponent = defineComponent({
  name: 'CodeSnippet',
  description:
    'Embedded code snippet with filename, line numbers, optional highlighted lines, and copy button.',
  props: z.object({
    filename: z.string().optional(),
    language: z.string().optional(),
    code: z.string(),
    highlightLines: z.array(z.number()).optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiCodeSnippet
        filename={ctx.props.filename}
        language={ctx.props.language}
        code={ctx.props.code ?? ''}
        highlightLines={ctx.props.highlightLines}
        onQuote={host.makeQuoteHandler?.(
          'CodeSnippet',
          ctx.props.filename ?? ctx.props.language ?? 'Code',
        )}
      />
    );
  },
});

export const OpenUiSliderComponent = defineComponent({
  name: 'Slider',
  description:
    'Live two-way reactive slider bound to a $variable (updates dependent stats/charts without an LLM round-trip).',
  props: z.object({
    label: z.string(),
    value: reactive(z.number()),
    min: z.number(),
    max: z.number(),
    step: z.number().optional(),
    unit: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const fieldName = () => ctx.componentId ?? ctx.statementId ?? ctx.props.label ?? 'slider';
    const field = () => ctx.useStateField<number>(fieldName(), ctx.props.value);
    const currentValue = () => {
      const v = Number(field().value);
      return Number.isFinite(v) ? v : (ctx.props.min ?? 0);
    };
    const formatted = () =>
      ctx.props.unit ? `${currentValue()} ${ctx.props.unit}` : String(currentValue());
    return (
      <div class="flex flex-col gap-1.5">
        <div class="flex items-center justify-between gap-2 text-caption">
          <span class="font-medium text-fg-primary">{ctx.props.label}</span>
          <span class="font-code text-fg-secondary tabular-nums">{formatted()}</span>
        </div>
        <RangeSlider
          min={ctx.props.min ?? 0}
          max={ctx.props.max ?? 100}
          step={ctx.props.step ?? 1}
          value={currentValue()}
          ariaLabel={ctx.props.label ?? 'Slider'}
          valueText={formatted()}
          onChange={(next) => {
            field().setValue(next);
          }}
        />
      </div>
    );
  },
});

export const OpenUiToggleComponent = defineComponent({
  name: 'Toggle',
  description: 'Live two-way reactive boolean toggle bound to a $variable.',
  props: z.object({
    label: z.string(),
    checked: reactive(z.boolean()),
    description: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const fieldName = () => ctx.componentId ?? ctx.statementId ?? ctx.props.label ?? 'toggle';
    const field = () => ctx.useStateField<boolean>(fieldName(), ctx.props.checked);
    return (
      <div class="flex flex-col gap-1">
        <Switch
          label={ctx.props.label ?? ''}
          checked={Boolean(field().value)}
          onChange={(next) => {
            field().setValue(next);
          }}
        />
        <Show when={ctx.props.description}>
          {(desc) => <p class="text-caption text-fg-muted">{desc()}</p>}
        </Show>
      </div>
    );
  },
});

export const OpenUiActionButtonComponent = defineComponent({
  name: 'ActionButton',
  description:
    'Interactive button executing OpenUI Lang ActionPlan steps (@Set, @Reset, @ToAssistant, @OpenUrl, Action([...])).',
  props: z.object({
    label: z.string(),
    action: action().optional(),
    variant: z.enum(['primary', 'secondary', 'ghost']).optional(),
  }),
  component: (ctx): JSX.Element => (
    <Button
      variant={ctx.props.variant ?? 'secondary'}
      size="sm"
      disabled={ctx.isStreaming()}
      onClick={() => {
        void ctx.triggerAction(ctx.props.label ?? '', ctx.props.action);
      }}
    >
      {ctx.props.label}
    </Button>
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
  description: 'Embedded hairline section container wrapping titled child GenUI components.',
  props: z.object({
    title: z.string().optional(),
    children: z.array(z.any()),
  }),
  component: (ctx): JSX.Element => (
    <div data-openui-card="true">
      <EmbeddedSection title={ctx.props.title}>
        <div class="flex flex-col gap-3">{ctx.renderNode(ctx.props.children)}</div>
      </EmbeddedSection>
    </div>
  ),
});

/** Canonical Usagii OpenUI Lang component library bound to embedded `--ura-*` SolidJS primitives. */
export const usagiiOpenUiLibrary: SolidLibrary = defineLibrary({
  id: 'usagii-genui',
  components: [
    OpenUiChoiceComponent,
    OpenUiFormComponent,
    OpenUiTableComponent,
    OpenUiTabsComponent,
    OpenUiDiagramComponent,
    OpenUiKeyValueCardComponent,
    OpenUiArchitectureStackComponent,
    OpenUiStepsComponent,
    OpenUiMetricBarsComponent,
    OpenUiStatusCardsComponent,
    OpenUiSecretInputComponent,
    OpenUiPagedPromptComponent,
    OpenUiStatRowComponent,
    OpenUiChartComponent,
    OpenUiInfoCardGridComponent,
    OpenUiMediaCardsComponent,
    OpenUiCodeSnippetComponent,
    OpenUiSliderComponent,
    OpenUiToggleComponent,
    OpenUiActionButtonComponent,
    OpenUiStackComponent,
    OpenUiGridComponent,
    OpenUiCardComponent,
  ],
});
