/**
 * @primitive MCP SEP-1865 `ui://` resource extractor and sanitizer (engine service).
 * @invariants Models MCP `_meta.ui.resourceUri` (`ui://...`) strictly as a separate
 * validated `McpUiResourceDescriptor` (`sandboxed: true`) — never as a 7th model macro.
 * Strips/ignores any embedded HTML or scripts and never executes HTML in the engine.
 * @consumers GenerativeUiStreamTransformer, DurableChatService, external MCP bridges.
 */
import {
  type McpUiResourceDescriptor,
  McpUiResourceDescriptorSchema,
  type UiCapabilityTier,
  type UiSpecPatch,
  UiSpecPatchSchema,
} from '@usagii/shared';

function readResourceUri(toolResult: unknown): string | null {
  if (typeof toolResult !== 'object' || toolResult === null || Array.isArray(toolResult)) {
    return null;
  }
  const obj = toolResult as Record<string, unknown>;
  const meta = obj._meta;
  if (typeof meta === 'object' && meta !== null && !Array.isArray(meta)) {
    const ui = (meta as Record<string, unknown>).ui;
    if (typeof ui === 'object' && ui !== null && !Array.isArray(ui)) {
      const uri = (ui as Record<string, unknown>).resourceUri;
      if (typeof uri === 'string') return uri;
    }
  }
  if (typeof obj.resourceUri === 'string') return obj.resourceUri;
  return null;
}

/**
 * Extracts and strictly validates a sandboxed `ui://` resource descriptor from an MCP tool result.
 * Any sibling HTML, script, or metadata properties are ignored and never forwarded or executed.
 */
export function extractMcpUiResource(toolResult: unknown): McpUiResourceDescriptor | null {
  const uri = readResourceUri(toolResult);
  if (!uri) return null;
  const parsed = McpUiResourceDescriptorSchema.safeParse({
    resourceUri: uri,
    sandboxed: true,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Normalizes a `SEP-1865` MCP tool result carrying `_meta.ui.resourceUri` (`ui://...`) into a
 * completed, sandboxed `ui_spec_patch` descriptor without adding a 7th model macro.
 */
export function normalizeMcpUiToolResult(input: {
  readonly turnId: string;
  readonly blockId: string;
  readonly sourceTier: UiCapabilityTier;
  readonly toolResult: unknown;
}): UiSpecPatch | null {
  const descriptor = extractMcpUiResource(input.toolResult);
  if (!descriptor) return null;
  return UiSpecPatchSchema.parse({
    type: 'ui_spec_patch',
    turnId: input.turnId,
    blockId: input.blockId,
    sourceTier: input.sourceTier,
    patches: [{ op: 'add', path: '/mcpResource', value: descriptor }],
    isComplete: true,
  });
}
