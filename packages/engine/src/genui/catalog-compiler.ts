/**
 * @primitive Prefix-frozen GenUI catalog compiler (engine service).
 * @invariants No turn data or LLM calls. Budget basis is gpt-tokenizer BPE over
 * system text plus serialized tools, NOT a universal vendor-token guarantee.
 * `frontier-spec` compiles a compact, frozen OpenUI Lang (` ```openui `) prompt prefix derived
 * directly from `@openuidev/lang-core` component metadata so the prompt prefix remains byte-identical
 * across turns for prompt-cache hits. The `guided-tools` tools are the shared frozen
 * `GENUI_SEMANTIC_TOOLS` (`semantic-tool-schemas.ts`), the same objects the `usagii-subagents`
 * MCP bridge lists, so ACP turns that get the bridge receive the `guided-tools` bundle and
 * unbridged ACP turns degrade to `frontier-spec` (`acp_guided_tools_unbridged`).
 * @consumers Context prefix compiler, engine-owned adapter tool loops, ACP gate, MCP spawn bridge,
 * `stream-parser.ts`.
 */
import {
  action,
  createLibrary,
  defineComponent,
  type LibraryJSONSchema,
} from '@openuidev/lang-core';
import { reactive } from '@openuidev/lang-core/runtime';
import type { UiCapabilityTier, UiRenderMode } from '@usagii/shared';
import { encode } from 'gpt-tokenizer';
import { z } from 'zod';
import { GENUI_SEMANTIC_TOOLS, type SemanticUiTool } from './semantic-tool-schemas';

export { buildGenUiMcpTools, type SemanticUiTool } from './semantic-tool-schemas';

type UiTier = UiCapabilityTier;
type RenderMode = UiRenderMode;

export interface GenUiCatalogBundle {
  readonly systemBlock: string;
  readonly tools: readonly SemanticUiTool[];
  readonly effectiveTier: UiTier;
  readonly degradedReason?: 'acp_guided_tools_unbridged';
}

const noopRenderer = () => null;
const VisualToneSchema = z.enum(['neutral', 'accent', 'info', 'success', 'warning', 'error']);
const ChoiceOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  desc: z.string().optional(),
});

const OPENUI_GENUI_LIBRARY = createLibrary({
  id: 'usagii-genui',
  components: [
    defineComponent({
      name: 'Stack',
      description: 'Flex stack container',
      props: z.object({
        children: z.array(z.any()),
        direction: z.enum(['vertical', 'horizontal']).optional(),
        gap: z.enum(['sm', 'md', 'lg']).optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'Grid',
      description: 'Multi-column grid container',
      props: z.object({
        children: z.array(z.any()),
        columns: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
        gap: z.enum(['sm', 'md', 'lg']).optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'Card',
      description: 'Titled embedded section',
      props: z.object({
        title: z.string().optional(),
        children: z.array(z.any()),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'Choice',
      description: 'Single/multi/card choice',
      props: z.object({
        q: z.string(),
        opts: z.array(ChoiceOptionSchema),
        submitLabel: z.string().optional(),
        multiple: z.boolean().optional(),
        layout: z.enum(['list', 'cards']).optional(),
        allowCustomAnswer: z.boolean().optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'Form',
      description: 'Structured input form',
      props: z.object({
        title: z.string(),
        fields: z.array(
          z.object({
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
          }),
        ),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'Table',
      description: 'Sortable data table',
      props: z.object({
        cols: z.array(z.string()),
        rows: z.array(z.array(z.string())),
        sortable: z.boolean().optional(),
        title: z.string().optional(),
        pageSize: z.number().optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'Tabs',
      description: 'Tabbed markdown panels',
      props: z.object({
        items: z.array(z.object({ label: z.string(), body: z.string() })),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'Diagram',
      description: 'Themed Mermaid SVG diagram',
      props: z.object({
        kind: z.enum(['flowchart', 'sequence', 'er']),
        code: z.string(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'KeyValueCard',
      description: 'Key-value summary',
      props: z.object({
        title: z.string().optional(),
        items: z.array(z.object({ k: z.string(), v: z.string() })),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'ArchitectureStack',
      description: 'Layered architecture stack',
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
      component: noopRenderer,
    }),
    defineComponent({
      name: 'Steps',
      description: 'Numbered step list',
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
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MetricBars',
      description: 'Horizontal metric bars',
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
      component: noopRenderer,
    }),
    defineComponent({
      name: 'StatusCards',
      description: 'Status card grid',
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
      component: noopRenderer,
    }),
    defineComponent({
      name: 'SecretInput',
      description: 'Ephemeral secret input',
      props: z.object({
        title: z.string(),
        envVar: z.string().optional(),
        description: z.string().optional(),
        placeholder: z.string().optional(),
        submitLabel: z.string().optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'PagedPrompt',
      description: 'Multi-step wizard prompt',
      props: z.object({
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
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'StatRow',
      description: 'KPI stat strip',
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
      component: noopRenderer,
    }),
    defineComponent({
      name: 'Chart',
      description: 'SVG bar/line/donut/radar chart',
      props: z.object({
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
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'InfoCardGrid',
      description: 'Structured info card grid',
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
      component: noopRenderer,
    }),
    defineComponent({
      name: 'MediaCards',
      description: 'Composable media card gallery',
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
      component: noopRenderer,
    }),
    defineComponent({
      name: 'CodeSnippet',
      description: 'Highlighted code snippet',
      props: z.object({
        filename: z.string().optional(),
        language: z.string().optional(),
        code: z.string(),
        highlightLines: z.array(z.number()).optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'Slider',
      description: 'Live reactive $var slider',
      props: z.object({
        label: z.string(),
        value: reactive(z.number()),
        min: z.number(),
        max: z.number(),
        step: z.number().optional(),
        unit: z.string().optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'Toggle',
      description: 'Live reactive $var toggle',
      props: z.object({
        label: z.string(),
        checked: reactive(z.boolean()),
        description: z.string().optional(),
      }),
      component: noopRenderer,
    }),
    defineComponent({
      name: 'ActionButton',
      description: 'ActionPlan button (@Set/@Reset/@ToAssistant/@OpenUrl)',
      props: z.object({
        label: z.string(),
        action: action().optional(),
        variant: z.enum(['primary', 'secondary', 'ghost']).optional(),
      }),
      component: noopRenderer,
    }),
  ],
});

/** Frozen JSON Schema for the Usagii OpenUI Lang component library (used by `stream-parser.ts`). */
export const OPENUI_GENUI_JSON_SCHEMA: LibraryJSONSchema = deepFreeze(
  OPENUI_GENUI_LIBRARY.toJSONSchema(),
);

const CORE_OPENUI_NAMES = [
  'Stack',
  'Card',
  'Choice',
  'Form',
  'Table',
  'Tabs',
  'Diagram',
  'KeyValueCard',
] as const;

const OPENUI_SPEC_COMPONENTS = OPENUI_GENUI_LIBRARY.toSpec().components;
const CORE_SIGNATURES = CORE_OPENUI_NAMES.map((name) => OPENUI_SPEC_COMPONENTS[name]?.signature)
  .filter(Boolean)
  .join('; ');
const EXTRA_NAMES = Object.keys(OPENUI_SPEC_COMPONENTS)
  .filter((name) => !(CORE_OPENUI_NAMES as readonly string[]).includes(name))
  .join(', ');

const FRONTIER = `\`\`\`openui (no ASCII/HTML): root=Comp(...), $v=val. Ex: root=Choice("Q",[{id:"a",label:"A"}]). ${CORE_SIGNATURES}. More: ${EXTRA_NAMES}. Sparse badge: :badge[Txt]{tone}.`;

// Tool names are referenced name-agnostically: on ACP harnesses the same tools arrive through the
// `usagii-subagents` MCP server and the harness may prefix them (e.g. `mcp__usagii-subagents__`).
const GUIDED =
  'You must use the ask_user_choice tool when a user decision blocks progress; request_user_form when multiple input fields are needed; render_diagram for flows, sequences or relationships. Tool names may carry an MCP prefix (usagii-subagents). Never replace these triggers with prose questions or ASCII diagrams. Use ordinary Markdown otherwise. Never emit HTML or layout primitives. Choice and Form block until submitted or aborted; Diagram renders immediately. Include stable choice IDs and named form fields. Keep labels concise. Never invent user answers.';

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const EMPTY_TOOLS: SemanticUiTool[] = [];
const BUNDLES = deepFreeze({
  'frontier-spec': { systemBlock: FRONTIER, tools: EMPTY_TOOLS, effectiveTier: 'frontier-spec' },
  'guided-tools': {
    systemBlock: GUIDED,
    tools: GENUI_SEMANTIC_TOOLS,
    effectiveTier: 'guided-tools',
  },
  'markdown-only': { systemBlock: '', tools: EMPTY_TOOLS, effectiveTier: 'markdown-only' },
} satisfies Record<UiTier, GenUiCatalogBundle>);
const UNBRIDGED = deepFreeze({
  ...BUNDLES['frontier-spec'],
  degradedReason: 'acp_guided_tools_unbridged',
} satisfies GenUiCatalogBundle);

/** Return a frozen, deterministic static catalog; never interpolate turn data. */
export function compileGenerativeUiPrompt(
  tier: UiTier,
  renderMode: RenderMode,
): GenUiCatalogBundle {
  return BUNDLES[renderMode === 'text-only' ? 'markdown-only' : tier];
}

/** Apply an explicit adapter capability gate without advertising unusable tools. */
export function compileGenUiCatalogBundle(
  tier: UiTier,
  renderMode: RenderMode,
  options: { readonly routeSupportsSemanticTools?: boolean } = {},
): GenUiCatalogBundle {
  if (
    tier === 'guided-tools' &&
    renderMode !== 'text-only' &&
    options.routeSupportsSemanticTools === false
  ) {
    return UNBRIDGED;
  }
  return compileGenerativeUiPrompt(tier, renderMode);
}

/** Measure all added bytes using the approved reproducible local BPE basis. */
export function measureGenUiBundleTokens(bundle: GenUiCatalogBundle) {
  const promptBpeTokens = encode(bundle.systemBlock).length;
  const serializedToolsBpeTokens =
    bundle.tools.length === 0 ? 0 : encode(JSON.stringify(bundle.tools)).length;
  return {
    promptBpeTokens,
    serializedToolsBpeTokens,
    totalBpeTokens: promptBpeTokens + serializedToolsBpeTokens,
  };
}

/** Static instructions first; callers append dynamic context only afterward. */
export function assembleStaticSystemPrefix(
  instructions: readonly string[],
  bundle: GenUiCatalogBundle,
): string {
  return [...instructions, bundle.systemBlock].filter(Boolean).join('\n\n');
}
