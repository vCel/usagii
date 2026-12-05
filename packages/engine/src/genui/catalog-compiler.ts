/**
 * @primitive Prefix-frozen GenUI catalog compiler (engine service).
 * @invariants No turn data or LLM calls. Budget basis is gpt-tokenizer BPE over
 * system text plus serialized tools, NOT a universal vendor-token guarantee. The `guided-tools`
 * tools are the shared frozen `GENUI_SEMANTIC_TOOLS` (`semantic-tool-schemas.ts`), the same
 * objects the `usagii-subagents` MCP bridge lists, so ACP turns that get the bridge receive the
 * `guided-tools` bundle and unbridged ACP turns degrade to `frontier-spec`
 * (`acp_guided_tools_unbridged`).
 * @consumers Context prefix compiler, engine-owned adapter tool loops, ACP gate, MCP spawn bridge.
 */
import type { UiCapabilityTier, UiRenderMode } from '@usagii/shared';
import { encode } from 'gpt-tokenizer';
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

const FRONTIER =
  'Prefer ```spec UI blocks for architectures, steps, comparisons, allocations, forms, choices; no ASCII boxes. Inside ```spec emit one JSON object {"type":...,"props":{...}} (no HTML, no nested spec in Tabs). Example: {"type":"Choice","props":{"q":"Pick","opts":[{"id":"a","label":"A"}]}}. s=string;b=boolean;t=neutral|accent|info|success|warning|error. Types: ArchitectureStack(title?:s,layers:{title:s,subtitle?:s,tone?:t,chips?:s[],bullets?:s[],columns?:{title:s,subtitle?:s,tone?:t}[],connector?:down|both|none}[],caption?:s); Steps(title?:s,items:{title:s,description?:s,badge?:s,tone?:t}[]); MetricBars(title?:s,items:{label:s,value:number,display?:s,tone?:t}[],caption?:s); StatusCards(title?:s,items:{title:s,badge?:s,tone?:t,description?:s,bullets?:s[],linkLabel?:s,linkUrl?:s}[]); Diagram(kind:flowchart|sequence|er,code:s; TD if >4 nodes); Table(cols:s[],rows:s[][],sortable?:b); Choice(q:s,opts:{id:s,label:s,desc?:s}[],submitLabel?:s); Form(title:s,fields:{name:s,label:s,type:text|number|select|boolean,def?:any,opts?:s[]}[]); Tabs(items:{label:s,body:s}[]); KeyValueCard(title?:s,items:{k:s,v:s}[]). Prose outside fences.';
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
