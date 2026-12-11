/**
 * @primitive Compact GenUI contracts and deterministic model-tier resolution.
 * @invariants Pure shared Zod contracts; no engine/UI imports or model calls.
 * Strict wire objects differ from explicitly sanitized model candidates.
 * Opaque values are bounded finite JSON with unsafe property names rejected.
 * @consumers Engine GenUI services, adapters, v1 IPC, future InlineBlockHost and MCP bridges.
 */
import { z } from 'zod';

export const UiCapabilityTierSchema = z.enum(['frontier-spec', 'guided-tools', 'markdown-only']);
export type UiCapabilityTier = z.infer<typeof UiCapabilityTierSchema>;
export const UiRenderModeSchema = z.enum(['auto', 'cards', 'text-only']);
export type UiRenderMode = z.infer<typeof UiRenderModeSchema>;

const UNSAFE_NAMES =
  /secret|password|passwd|apikey|api_key|authorization|credential|cookie|bearer|accesstoken|refreshtoken|sessiontoken|privatekey/i;
const PROTOTYPE_NAMES = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_JSON_BYTES = 65_536;
const encoder = new TextEncoder();

function unsafeName(name: string): boolean {
  return (
    name.toLowerCase() === 'ephemeralvalue' ||
    PROTOTYPE_NAMES.has(name) ||
    UNSAFE_NAMES.test(name) ||
    /^(?:key|token)$/i.test(name)
  );
}

/** Validate opaque data without exposing a recursive public type to DeepKeys. */
function isSafeJson(value: unknown): boolean {
  let nodes = 0;
  const ancestors = new Set<object>();
  function visit(item: unknown, depth: number): boolean {
    nodes += 1;
    if (nodes > 4096 || depth > 8) return false;
    if (item === null || typeof item === 'boolean') return true;
    if (typeof item === 'number') return Number.isFinite(item);
    if (typeof item === 'string') return item.length <= MAX_JSON_BYTES;
    if (typeof item !== 'object' || ancestors.has(item)) return false;
    const proto = Object.getPrototypeOf(item);
    if (!Array.isArray(item) && proto !== Object.prototype && proto !== null) return false;
    ancestors.add(item);
    let valid = true;
    if (Array.isArray(item)) {
      valid = item.length <= 4096 && item.every((child) => visit(child, depth + 1));
      // Sparse arrays and custom array properties are not canonical JSON data.
      valid &&= Object.keys(item).length === item.length;
    } else {
      for (const name of Reflect.ownKeys(item)) {
        if (typeof name !== 'string' || unsafeName(name)) {
          valid = false;
          break;
        }
        const descriptor = Object.getOwnPropertyDescriptor(item, name);
        if (
          !descriptor ||
          !('value' in descriptor) ||
          !descriptor.enumerable ||
          !visit(descriptor.value, depth + 1)
        ) {
          valid = false;
          break;
        }
      }
    }
    ancestors.delete(item);
    return valid;
  }
  try {
    if (!visit(value, 0)) return false;
    const serialized = JSON.stringify(value);
    return typeof serialized === 'string' && encoder.encode(serialized).length <= MAX_JSON_BYTES;
  } catch {
    return false;
  }
}

export const SafeJsonSchema = z.unknown().refine(isSafeJson, 'invalid GenUI JSON');
const shortText = z.string().min(1).max(512);
const text = z.string().max(4096);
const id = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value.trim().length > 0);
const stateName = id.refine((value) => !unsafeName(value), 'invalid GenUI identifier');
const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

export const DiagramSchema = z.strictObject({
  kind: z.enum(['flowchart', 'sequence', 'er']),
  code: z.string().min(1).max(65_536),
});
export const TableSchema = z
  .strictObject({
    title: shortText.optional(),
    cols: z.array(shortText).min(1).max(64),
    rows: z.array(z.array(text).max(64)).max(512),
    sortable: z.boolean().optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
  })
  .refine(
    (value) => value.rows.every((row) => row.length === value.cols.length),
    'invalid table width',
  );
/**
 * Option id the UI submits when the user picks the extra "Other" row of a `Choice` with
 * `allowCustomAnswer`; the typed text travels as `customAnswer`.
 */
export const CHOICE_CUSTOM_ANSWER_ID = '__other__';
/** Longest `customAnswer` the engine accepts for a `Choice` "Other" answer. */
export const MAX_CHOICE_CUSTOM_ANSWER_CHARS = 4096;
/** Most files the inline attachment bar may send with one answer. */
export const MAX_INLINE_ATTACHMENTS = 6;
/** Longest inline `data:` URL an attachment may carry; larger files send name, type and size only. */
export const MAX_INLINE_ATTACHMENT_DATA_URL_CHARS = 32_768;

const ChoiceOptionSchema = z.strictObject({
  id: stateName,
  label: shortText,
  desc: text.optional(),
});
export const ChoiceSchema = z
  .strictObject({
    q: z.string().min(1).max(4096),
    opts: z.array(ChoiceOptionSchema).min(1).max(128),
    submitLabel: shortText.optional(),
    multiple: z.boolean().optional(),
    layout: z.enum(['list', 'cards']).optional(),
    allowCustomAnswer: z.boolean().optional(),
  })
  .refine(
    (value) => new Set(value.opts.map((option) => option.id)).size === value.opts.length,
    'duplicate choice ID',
  );
const FormFieldSchema = z.strictObject({
  name: stateName,
  label: shortText,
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
  def: SafeJsonSchema.optional(),
  opts: z.array(shortText).max(128).optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  step: z.number().finite().positive().optional(),
  unit: shortText.optional(),
  placeholder: shortText.optional(),
});
export const FormSchema = z
  .strictObject({
    title: shortText,
    fields: z.array(FormFieldSchema).min(1).max(64),
  })
  .refine(
    (value) => new Set(value.fields.map((field) => field.name)).size === value.fields.length,
    'duplicate field name',
  );
const TabItemSchema = z.strictObject({ label: shortText, body: z.string().max(16_384) });
export const TabsSchema = z.strictObject({ items: z.array(TabItemSchema).min(1).max(32) });
const KeyValueItemSchema = z.strictObject({ k: text, v: text });
export const KeyValueCardSchema = z.strictObject({
  title: shortText.optional(),
  items: z.array(KeyValueItemSchema).max(128),
});

const VisualToneSchema = z.enum(['neutral', 'accent', 'info', 'success', 'warning', 'error']);
const ArchitectureColumnSchema = z.strictObject({
  title: shortText,
  subtitle: text.optional(),
  tone: VisualToneSchema.optional(),
});
const ArchitectureLayerSchema = z.strictObject({
  title: shortText,
  subtitle: text.optional(),
  tone: VisualToneSchema.optional(),
  chips: z.array(shortText).max(12).optional(),
  bullets: z.array(text).max(12).optional(),
  columns: z.array(ArchitectureColumnSchema).max(4).optional(),
  connector: z.enum(['down', 'both', 'none']).optional(),
});
export const ArchitectureStackSchema = z.strictObject({
  title: shortText.optional(),
  layers: z.array(ArchitectureLayerSchema).min(1).max(12),
  caption: text.optional(),
});

const StepItemSchema = z.strictObject({
  title: shortText,
  description: text.optional(),
  badge: shortText.optional(),
  tone: VisualToneSchema.optional(),
});
export const StepsSchema = z.strictObject({
  title: shortText.optional(),
  items: z.array(StepItemSchema).min(1).max(16),
});

const MetricBarItemSchema = z.strictObject({
  label: shortText,
  value: z.number().finite().min(0).max(100),
  display: shortText.optional(),
  tone: VisualToneSchema.optional(),
});
export const MetricBarsSchema = z.strictObject({
  title: shortText.optional(),
  items: z.array(MetricBarItemSchema).min(1).max(16),
  caption: text.optional(),
});

const StatusCardItemSchema = z.strictObject({
  title: shortText,
  badge: shortText.optional(),
  tone: VisualToneSchema.optional(),
  description: text.optional(),
  bullets: z.array(text).max(12).optional(),
  linkLabel: shortText.optional(),
  linkUrl: text.optional(),
});
export const StatusCardsSchema = z.strictObject({
  title: shortText.optional(),
  items: z.array(StatusCardItemSchema).min(1).max(16),
});

export const SecretInputSchema = z.strictObject({
  title: shortText,
  envVar: shortText.optional(),
  description: text.optional(),
  placeholder: shortText.optional(),
  submitLabel: shortText.optional(),
});

const PagedPromptPageSchema = z.strictObject({
  id: stateName,
  question: z.string().min(1).max(1024),
  kind: z.enum(['choice', 'multi-choice', 'text']),
  opts: z.array(ChoiceOptionSchema).max(32).optional(),
  placeholder: shortText.optional(),
});
export const PagedPromptSchema = z
  .strictObject({
    title: shortText,
    pages: z.array(PagedPromptPageSchema).min(1).max(12),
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
  });

const StatRowItemSchema = z.strictObject({
  value: shortText,
  label: shortText,
  delta: shortText.optional(),
  deltaDir: z.enum(['up', 'down', 'flat']).optional(),
});
export const StatRowSchema = z.strictObject({
  title: shortText.optional(),
  items: z.array(StatRowItemSchema).min(1).max(6),
});

const ChartSeriesSchema = z.strictObject({
  name: shortText,
  values: z.array(z.number().finite()).min(1).max(48),
  tone: VisualToneSchema.optional(),
});
export const ChartSchema = z
  .strictObject({
    title: shortText.optional(),
    kind: z.enum(['bar', 'line', 'donut', 'radar']),
    labels: z.array(shortText).min(1).max(48),
    series: z.array(ChartSeriesSchema).min(1).max(6),
    caption: text.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.kind !== 'donut' && val.kind !== 'radar') return;
    for (let sIdx = 0; sIdx < val.series.length; sIdx += 1) {
      const series = val.series[sIdx];
      if (!series) continue;
      for (let vIdx = 0; vIdx < series.values.length; vIdx += 1) {
        const value = series.values[vIdx];
        if (value !== undefined && value < 0) {
          ctx.addIssue({
            code: 'custom',
            path: ['series', sIdx, 'values', vIdx],
            message: `${val.kind} charts require non-negative values`,
          });
        }
      }
    }
  });

const InfoCardGridItemSchema = z.strictObject({
  title: shortText,
  subtitle: text.optional(),
  metric: shortText.optional(),
  metricContext: shortText.optional(),
  tone: VisualToneSchema.optional(),
});
export const InfoCardGridSchema = z.strictObject({
  title: shortText.optional(),
  subtitle: text.optional(),
  chips: z.array(shortText).max(12).optional(),
  items: z.array(InfoCardGridItemSchema).min(1).max(12),
});

const MediaCardItemSchema = z.strictObject({
  variant: z.enum(['overlay', 'split', 'compact']).optional(),
  src: text.optional(),
  alt: shortText.optional(),
  title: shortText,
  subtitle: text.optional(),
  badge: shortText.optional(),
  chips: z.array(shortText).max(8).optional(),
  href: text.optional(),
});
export const MediaCardsSchema = z.strictObject({
  title: shortText.optional(),
  subtitle: text.optional(),
  layout: z.enum(['carousel', 'stack', 'grid']).optional(),
  items: z.array(MediaCardItemSchema).min(1).max(12),
});

export const CodeSnippetSchema = z.strictObject({
  filename: shortText.optional(),
  language: shortText.optional(),
  code: z.string().min(1).max(65_536),
  highlightLines: z.array(z.number().int().min(1).max(10_000)).max(64).optional(),
});

export const UiMacroSchema = z
  .discriminatedUnion('type', [
    z.strictObject({ type: z.literal('Diagram'), props: DiagramSchema }),
    z.strictObject({ type: z.literal('Table'), props: TableSchema }),
    z.strictObject({ type: z.literal('Choice'), props: ChoiceSchema }),
    z.strictObject({ type: z.literal('Form'), props: FormSchema }),
    z.strictObject({ type: z.literal('Tabs'), props: TabsSchema }),
    z.strictObject({ type: z.literal('KeyValueCard'), props: KeyValueCardSchema }),
    z.strictObject({ type: z.literal('ArchitectureStack'), props: ArchitectureStackSchema }),
    z.strictObject({ type: z.literal('Steps'), props: StepsSchema }),
    z.strictObject({ type: z.literal('MetricBars'), props: MetricBarsSchema }),
    z.strictObject({ type: z.literal('StatusCards'), props: StatusCardsSchema }),
    z.strictObject({ type: z.literal('SecretInput'), props: SecretInputSchema }),
    z.strictObject({ type: z.literal('PagedPrompt'), props: PagedPromptSchema }),
    z.strictObject({ type: z.literal('StatRow'), props: StatRowSchema }),
    z.strictObject({ type: z.literal('Chart'), props: ChartSchema }),
    z.strictObject({ type: z.literal('InfoCardGrid'), props: InfoCardGridSchema }),
    z.strictObject({ type: z.literal('MediaCards'), props: MediaCardsSchema }),
    z.strictObject({ type: z.literal('CodeSnippet'), props: CodeSnippetSchema }),
  ])
  .refine(isSafeJson, 'invalid GenUI macro');
export type UiMacro = z.infer<typeof UiMacroSchema>;

function pick(
  input: unknown,
  names: readonly string[],
  nullableKeys: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('invalid GenUI candidate');
  }
  const output: Record<string, unknown> = {};
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(input, name);
    if (!descriptor || !('value' in descriptor) || descriptor.value === undefined) continue;
    if (descriptor.value === null && !nullableKeys.has(name)) continue;
    output[name] = descriptor.value;
  }
  return output;
}

const FORM_FIELD_NULLABLE_KEYS = new Set(['def']);

/** Strip unknown model props only; unsupported component types never coerce. */
export function normalizeUiMacro(candidate: unknown): UiMacro {
  const outer = pick(candidate, ['type', 'props']);
  const type = outer.type;
  let props: Record<string, unknown>;
  if (type === 'Diagram') props = pick(outer.props, ['kind', 'code']);
  else if (type === 'Table')
    props = pick(outer.props, ['title', 'cols', 'rows', 'sortable', 'pageSize']);
  else if (type === 'Choice') {
    props = pick(outer.props, [
      'q',
      'opts',
      'submitLabel',
      'multiple',
      'layout',
      'allowCustomAnswer',
    ]);
    if (Array.isArray(props.opts))
      props.opts = props.opts.map((item) => pick(item, ['id', 'label', 'desc']));
  } else if (type === 'Form') {
    props = pick(outer.props, ['title', 'fields']);
    if (Array.isArray(props.fields))
      props.fields = props.fields.map((item) =>
        pick(
          item,
          ['name', 'label', 'type', 'def', 'opts', 'min', 'max', 'step', 'unit', 'placeholder'],
          FORM_FIELD_NULLABLE_KEYS,
        ),
      );
  } else if (type === 'Tabs') {
    props = pick(outer.props, ['items']);
    if (Array.isArray(props.items))
      props.items = props.items.map((item) => pick(item, ['label', 'body']));
  } else if (type === 'KeyValueCard') {
    props = pick(outer.props, ['title', 'items']);
    if (Array.isArray(props.items)) props.items = props.items.map((item) => pick(item, ['k', 'v']));
  } else if (type === 'ArchitectureStack') {
    props = pick(outer.props, ['title', 'layers', 'caption']);
    if (Array.isArray(props.layers)) {
      props.layers = props.layers.map((layer) => {
        const picked = pick(layer, [
          'title',
          'subtitle',
          'tone',
          'chips',
          'bullets',
          'columns',
          'connector',
        ]);
        if (Array.isArray(picked.columns)) {
          picked.columns = picked.columns.map((col) => pick(col, ['title', 'subtitle', 'tone']));
        }
        return picked;
      });
    }
  } else if (type === 'Steps') {
    props = pick(outer.props, ['title', 'items']);
    if (Array.isArray(props.items))
      props.items = props.items.map((item) =>
        pick(item, ['title', 'description', 'badge', 'tone']),
      );
  } else if (type === 'MetricBars') {
    props = pick(outer.props, ['title', 'items', 'caption']);
    if (Array.isArray(props.items))
      props.items = props.items.map((item) => pick(item, ['label', 'value', 'display', 'tone']));
  } else if (type === 'StatusCards') {
    props = pick(outer.props, ['title', 'items']);
    if (Array.isArray(props.items))
      props.items = props.items.map((item) =>
        pick(item, ['title', 'badge', 'tone', 'description', 'bullets', 'linkLabel', 'linkUrl']),
      );
  } else if (type === 'SecretInput') {
    props = pick(outer.props, ['title', 'envVar', 'description', 'placeholder', 'submitLabel']);
  } else if (type === 'PagedPrompt') {
    props = pick(outer.props, ['title', 'pages']);
    if (Array.isArray(props.pages)) {
      props.pages = props.pages.map((page) => {
        const picked = pick(page, ['id', 'question', 'kind', 'opts', 'placeholder']);
        if (Array.isArray(picked.opts)) {
          picked.opts = picked.opts.map((opt) => pick(opt, ['id', 'label', 'desc']));
        }
        return picked;
      });
    }
  } else if (type === 'StatRow') {
    props = pick(outer.props, ['title', 'items']);
    if (Array.isArray(props.items)) {
      props.items = props.items.map((item) => pick(item, ['value', 'label', 'delta', 'deltaDir']));
    }
  } else if (type === 'Chart') {
    props = pick(outer.props, ['title', 'kind', 'labels', 'series', 'caption']);
    if (Array.isArray(props.series)) {
      props.series = props.series.map((s) => pick(s, ['name', 'values', 'tone']));
    }
  } else if (type === 'InfoCardGrid') {
    props = pick(outer.props, ['title', 'subtitle', 'chips', 'items']);
    if (Array.isArray(props.items)) {
      props.items = props.items.map((item) =>
        pick(item, ['title', 'subtitle', 'metric', 'metricContext', 'tone']),
      );
    }
  } else if (type === 'MediaCards') {
    props = pick(outer.props, ['title', 'subtitle', 'layout', 'items']);
    if (Array.isArray(props.items)) {
      props.items = props.items.map((item) =>
        pick(item, ['variant', 'src', 'alt', 'title', 'subtitle', 'badge', 'chips', 'href']),
      );
    }
  } else if (type === 'CodeSnippet') {
    props = pick(outer.props, ['filename', 'language', 'code', 'highlightLines']);
  } else throw new Error('unsupported GenUI component');
  return UiMacroSchema.parse({ type, props });
}

function safePointer(value: string): boolean {
  if (value === '') return true;
  if (!value.startsWith('/') || /~(?![01])/.test(value)) return false;
  return value
    .slice(1)
    .split('/')
    .every((part) => {
      const decoded = part.replace(/~1/g, '/').replace(/~0/g, '~');
      return !unsafeName(decoded);
    });
}
const pointer = z.string().max(1024).refine(safePointer, 'invalid GenUI pointer');
export const JsonPatchOpSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('add'), path: pointer, value: SafeJsonSchema }),
  z.strictObject({ op: z.literal('replace'), path: pointer, value: SafeJsonSchema }),
  z.strictObject({ op: z.literal('test'), path: pointer, value: SafeJsonSchema }),
  z.strictObject({ op: z.literal('remove'), path: pointer }),
  z.strictObject({ op: z.literal('move'), path: pointer, from: pointer }),
  z.strictObject({ op: z.literal('copy'), path: pointer, from: pointer }),
]);
export type JsonPatchOp = z.infer<typeof JsonPatchOpSchema>;
const patches = z.array(JsonPatchOpSchema).max(128).refine(isSafeJson, 'invalid GenUI patches');

export const UiSpecPatchSchema = z.strictObject({
  type: z.literal('ui_spec_patch'),
  turnId: id,
  blockId: id,
  sourceTier: UiCapabilityTierSchema,
  patches,
  isComplete: z.boolean(),
});
export type UiSpecPatch = z.infer<typeof UiSpecPatchSchema>;
export const UiInteractionSubmitSchema = z
  .strictObject({
    threadId: uuid,
    turnId: uuid,
    blockId: id,
    actionId: id.max(64),
    interaction: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('submit'), value: SafeJsonSchema }),
      z.strictObject({ kind: z.literal('local'), patches }),
    ]),
  })
  .refine(isSafeJson, 'invalid GenUI interaction');
export type UiInteractionSubmit = z.infer<typeof UiInteractionSubmitSchema>;

export const UiActionRejectionCodeSchema = z.enum([
  'stale_action',
  'wrong_turn',
  'invalid_value',
  'aborted',
  'not_found',
  'unsupported_action',
]);
export type UiActionRejectionCode = z.infer<typeof UiActionRejectionCodeSchema>;

export const UiActionResultOkSchema = z.strictObject({
  type: z.literal('ui_action_result'),
  turnId: id,
  blockId: id,
  actionId: id.max(64),
  status: z.literal('ok'),
});
export const UiActionResultRejectedSchema = UiActionResultOkSchema.extend({
  status: z.literal('rejected'),
  code: UiActionRejectionCodeSchema,
});
export const UiActionResultSchema = z.discriminatedUnion('status', [
  UiActionResultOkSchema,
  UiActionResultRejectedSchema,
]);
export type UiActionResult = z.infer<typeof UiActionResultSchema>;

/** Durable v1 wire payload for `ui_spec_patch` (outer envelope carries `type`). */
export const UiSpecPatchWirePayloadSchema = z.strictObject({
  threadId: uuid,
  turnId: uuid,
  blockId: id,
  sourceTier: UiCapabilityTierSchema,
  patches,
  isComplete: z.boolean(),
});
export type UiSpecPatchWirePayload = z.infer<typeof UiSpecPatchWirePayloadSchema>;

/** Durable v1 wire payload for `ui_action_result` (outer envelope carries `type`). */
export const UiActionResultWirePayloadSchema = z.discriminatedUnion('status', [
  z.strictObject({
    threadId: uuid,
    turnId: uuid,
    blockId: id,
    actionId: id.max(64),
    status: z.literal('ok'),
  }),
  z.strictObject({
    threadId: uuid,
    turnId: uuid,
    blockId: id,
    actionId: id.max(64),
    status: z.literal('rejected'),
    code: UiActionRejectionCodeSchema,
  }),
]);
export type UiActionResultWirePayload = z.infer<typeof UiActionResultWirePayloadSchema>;

/** Normalized AgentEvent schema for `ui_spec_patch` (`v: 1`, `kind` + `type`). */
export const UiSpecPatchAgentEventSchema = UiSpecPatchSchema.extend({
  v: z.literal(1),
  kind: z.literal('ui_spec_patch'),
});

/** Normalized AgentEvent schema for `ui_action_result` (`v: 1`, `kind` + `type`). */
export const UiActionResultAgentEventSchema = z
  .strictObject({
    v: z.literal(1),
    kind: z.literal('ui_action_result'),
    type: z.literal('ui_action_result'),
    turnId: id,
    blockId: id,
    actionId: id.max(64),
    status: z.enum(['ok', 'rejected']),
    code: UiActionRejectionCodeSchema.optional(),
  })
  .refine(
    (value) =>
      (value.status === 'ok' && value.code === undefined) ||
      (value.status === 'rejected' && value.code !== undefined),
    'invalid GenUI action result',
  );

function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value);
}

export const McpUiResourceDescriptorSchema = z.strictObject({
  resourceUri: z
    .string()
    .max(512)
    .refine((value) => {
      if (hasControlOrSpace(value)) return false;
      try {
        const url = new URL(value);
        return (
          url.protocol === 'ui:' &&
          url.host.length > 0 &&
          url.pathname.length > 1 &&
          !url.username &&
          !url.password &&
          !url.hash
        );
      } catch {
        return false;
      }
    }, 'invalid sandbox resource URI'),
  sandboxed: z.literal(true),
});
export type McpUiResourceDescriptor = z.infer<typeof McpUiResourceDescriptorSchema>;

/** Infer capability tier for any model; explicit overrides use the resolver. */
export function inferUiCapabilityTier(providerId: string, modelId: string): UiCapabilityTier {
  const provider = providerId.toLowerCase();
  const model = modelId.toLowerCase();
  const local =
    /ollama|lmstudio|lm-studio|local/.test(provider) || /^(?:ollama|local|lmstudio)\//.test(model);
  const moe = model.match(/(?:^|[-_/:])(\d+)x(\d+(?:\.\d+)?)b(?:$|[-_/:])/);
  const parameter = model.match(/(?:^|[-_/:])(\d+(?:\.\d+)?)b(?:$|[-_/:])/);
  const size = moe ? Number(moe[1]) * Number(moe[2]) : parameter ? Number(parameter[1]) : undefined;
  if (/glm[-.]5|deepseek|kimi|qwen/.test(model) && (!local || size === undefined || size >= 32)) {
    return 'guided-tools';
  }
  if (local && size !== undefined && size >= 32) return 'guided-tools';
  return 'frontier-spec';
}

/** Resolve an optional per-model override before applying deterministic inference. */
export function resolveUiCapabilityTier(metadata: {
  readonly providerId: string;
  readonly modelId: string;
  readonly uiTier?: UiCapabilityTier;
}): UiCapabilityTier {
  return metadata.uiTier ?? inferUiCapabilityTier(metadata.providerId, metadata.modelId);
}
