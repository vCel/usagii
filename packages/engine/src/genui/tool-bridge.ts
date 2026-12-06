/**
 * @primitive Tier 2 GenUI semantic tool bridge & unified patch emitter (engine service).
 * @invariants Maps `ask_user_choice`, `request_user_form`, and `render_diagram` deterministically
 * into the exact same normalized RFC 6902 `ui_spec_patch` contract as Tier 1 ```` ```spec ````
 * streams (`/root` = `"main"`, `/elements/main` = validated `UiMacro`). Repairs malformed Tier 2
 * tool arguments locally via `@boundaryml/baml` SAP (`baml-sap.ts`, zero network/second LLM).
 * `render_diagram` resolves immediately with `{ rendered: true }`; `ask_user_choice` and
 * `request_user_form` suspend on `GenUiInteractionCoordinator` until validated single-use submit
 * or parent `AbortSignal` (`<250ms`). On ACP the tools are delivered through the
 * `usagii-subagents` MCP bridge (`resolveTurnGenUiRouting`); an ACP `guided-tools` turn without
 * the bridge (no pipe, WSL, harness `mcpTools: false`, or a short harness MCP timeout) degrades
 * to `frontier-spec` (`degradedReason: 'acp_guided_tools_unbridged'`, `0` advertised tools).
 * @consumers OpenRouterAdapter, FakeAdapter, DurableChatService (incl. MCP `genui.bridge.call`),
 * genui tests.
 */
import {
  JsonPatchOpSchema,
  normalizeUiMacro,
  resolveUiCapabilityTier,
  type UiCapabilityTier,
  type UiMacro,
  type UiRenderMode,
  type UiSpecPatch,
  UiSpecPatchSchema,
} from '@usagii/shared';
import { parseMacroSpec } from './baml-sap';
import { compileGenUiCatalogBundle, type GenUiCatalogBundle } from './catalog-compiler';
import type {
  GenUiInteractionCoordinator,
  PendingInteractiveMacro,
} from './interaction-coordinator';

export type GenUiSemanticToolName = 'ask_user_choice' | 'request_user_form' | 'render_diagram';

export const GENUI_SEMANTIC_TOOL_NAMES: ReadonlySet<string> = new Set<GenUiSemanticToolName>([
  'ask_user_choice',
  'request_user_form',
  'render_diagram',
]);

const TOOL_TO_MACRO_TYPE: Readonly<Record<GenUiSemanticToolName, UiMacro['type']>> = {
  ask_user_choice: 'Choice',
  request_user_form: 'Form',
  render_diagram: 'Diagram',
};

export interface GenUiToolBridgeOptions {
  readonly coordinator: GenUiInteractionCoordinator;
  readonly onPatch: (patch: UiSpecPatch) => void;
}

export interface ExecuteSemanticToolInput {
  readonly threadId: string;
  readonly turnId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly rawArguments: string | Record<string, unknown>;
  readonly signal?: AbortSignal;
}

/**
 * Resolves the effective static GenUI catalog bundle for a turn, applying per-model `uiTier`
 * overrides and explicitly degrading unbridged ACP `guided-tools` turns to `frontier-spec`
 * (`degradedReason: 'acp_guided_tools_unbridged'`). ACP callers pass
 * `acpSupportsSemanticTools` from `resolveTurnGenUiRouting`.
 */
export function resolveTurnGenUiBundle(input: {
  readonly providerId: string;
  readonly modelId: string;
  readonly uiTier?: UiCapabilityTier;
  readonly renderMode?: UiRenderMode;
  readonly route: 'fake' | 'openrouter' | 'acp';
  readonly acpSupportsSemanticTools?: boolean;
}): GenUiCatalogBundle {
  const tier = resolveUiCapabilityTier({
    providerId: input.providerId,
    modelId: input.modelId,
    ...(input.uiTier !== undefined ? { uiTier: input.uiTier } : {}),
  });
  const routeSupportsSemanticTools =
    input.route === 'acp' ? Boolean(input.acpSupportsSemanticTools) : true;
  return compileGenUiCatalogBundle(tier, input.renderMode ?? 'auto', {
    routeSupportsSemanticTools,
  });
}

/**
 * @primitive resolveTurnGenUiRouting
 * @invariants Pure ACP tier routing. `guided-tools` (not text-only) gets the real `guided-tools`
 * bundle and all three GenUI tools on the `usagii-subagents` MCP bridge only when the harness
 * loads session MCP servers (`mcpTools`), its MCP tool timeout allows blocking calls, and the
 * bridge is available (pipe present, non-WSL). Otherwise the bundle is exactly
 * `resolveTurnGenUiBundle`'s degraded `frontier-spec` (`acp_guided_tools_unbridged`); when only the
 * timeout blocks it, `render_diagram` (non-blocking) is still offered over MCP. Other tiers get
 * no GenUI MCP tools. Non-ACP routes are unchanged.
 * @consumers `DurableChatService` ACP turn launch, `packages/engine/test/genui-harness-bridge.test.ts`
 */
export function resolveTurnGenUiRouting(input: {
  readonly providerId: string;
  readonly modelId: string;
  readonly uiTier?: UiCapabilityTier;
  readonly renderMode?: UiRenderMode;
  readonly route: 'fake' | 'openrouter' | 'acp';
  readonly harnessMcpTools: boolean;
  readonly harnessBlockingMcpTools: boolean;
  readonly bridgeAvailable: boolean;
}): {
  readonly bundle: GenUiCatalogBundle;
  readonly bridgeTools: readonly GenUiSemanticToolName[];
} {
  const renderMode = input.renderMode ?? 'auto';
  const tier = resolveUiCapabilityTier({
    providerId: input.providerId,
    modelId: input.modelId,
    ...(input.uiTier !== undefined ? { uiTier: input.uiTier } : {}),
  });
  const mcpReachable = input.route === 'acp' && input.harnessMcpTools && input.bridgeAvailable;
  const semantic = mcpReachable && input.harnessBlockingMcpTools;
  const bundle = resolveTurnGenUiBundle({
    providerId: input.providerId,
    modelId: input.modelId,
    ...(input.uiTier !== undefined ? { uiTier: input.uiTier } : {}),
    renderMode,
    route: input.route,
    acpSupportsSemanticTools: semantic,
  });
  const guided = tier === 'guided-tools' && renderMode !== 'text-only';
  const bridgeTools: readonly GenUiSemanticToolName[] =
    input.route !== 'acp' || !guided || !mcpReachable
      ? []
      : bundle.effectiveTier === 'guided-tools'
        ? ['ask_user_choice', 'request_user_form', 'render_diagram']
        : ['render_diagram'];
  return { bundle, bridgeTools };
}

function parseToolMacro(
  toolName: GenUiSemanticToolName,
  rawArguments: string | Record<string, unknown>,
): UiMacro {
  const macroType = TOOL_TO_MACRO_TYPE[toolName];

  if (typeof rawArguments === 'object' && rawArguments !== null) {
    return normalizeUiMacro({ type: macroType, props: rawArguments });
  }

  const trimmed = rawArguments.trim();
  try {
    const parsed = JSON.parse(trimmed);
    return normalizeUiMacro({ type: macroType, props: parsed });
  } catch {
    // Malformed Tier 2 JSON arguments: wrap with macro discriminator and repair locally via BAML SAP.
    const wrapped = `{"type":"${macroType}","props":${trimmed}}`;
    const repaired = parseMacroSpec(wrapped);
    const macro = normalizeUiMacro(repaired);
    if (macro.type !== macroType) {
      throw new Error('genui_tool_macro_mismatch');
    }
    return macro;
  }
}

/**
 * Builds the single complete `guided-tools` `ui_spec_patch` for a normalized macro
 * (`/root = "main"`, `/elements/main = macro`), the exact shape Tier 1 streams produce.
 */
export function buildGenUiMacroPatch(turnId: string, blockId: string, macro: UiMacro): UiSpecPatch {
  return UiSpecPatchSchema.parse({
    type: 'ui_spec_patch',
    turnId,
    blockId,
    sourceTier: 'guided-tools',
    patches: [
      JsonPatchOpSchema.parse({ op: 'add', path: '/root', value: 'main' }),
      JsonPatchOpSchema.parse({ op: 'add', path: '/elements/main', value: macro }),
    ],
    isComplete: true,
  });
}

export class GenUiToolBridge {
  private readonly coordinator: GenUiInteractionCoordinator;
  private readonly onPatch: (patch: UiSpecPatch) => void;

  constructor(options: GenUiToolBridgeOptions) {
    this.coordinator = options.coordinator;
    this.onPatch = options.onPatch;
  }

  /** Returns true when `toolName` is one of the 3 built-in Tier 2 GenUI semantic tools. */
  isSemanticTool(toolName: string): toolName is GenUiSemanticToolName {
    return GENUI_SEMANTIC_TOOL_NAMES.has(toolName);
  }

  /**
   * Executes one Tier 2 semantic tool call, emitting the exact same normalized RFC 6902
   * `ui_spec_patch` shape as Tier 1 ```` ```spec ```` streams.
   */
  async executeToolCall(input: ExecuteSemanticToolInput): Promise<Record<string, unknown>> {
    if (!this.isSemanticTool(input.toolName)) {
      return { error: 'unsupported_tool' };
    }
    // Already cancelled (e.g. while tool hooks ran): never emit a card nobody can answer.
    if (input.signal?.aborted) return { aborted: true };

    let macro: UiMacro;
    try {
      macro = parseToolMacro(input.toolName, input.rawArguments);
    } catch {
      return { error: 'invalid_arguments' };
    }

    const blockId = `tool-${input.callId}`;
    this.onPatch(buildGenUiMacroPatch(input.turnId, blockId, macro));

    if (macro.type === 'Diagram') {
      this.coordinator.registerKnownBlock(input.threadId, input.turnId, blockId);
      return { rendered: true };
    }

    const interactiveMacro = macro as PendingInteractiveMacro;
    const answer = await this.coordinator.awaitInteraction({
      threadId: input.threadId,
      turnId: input.turnId,
      blockId,
      macro: interactiveMacro,
      signal: input.signal,
    });
    if (typeof answer === 'object' && answer !== null && !Array.isArray(answer)) {
      return answer as Record<string, unknown>;
    }
    return { value: answer };
  }
}
