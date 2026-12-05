import { z } from 'zod';

/**
 * @primitive UiaComputerUseContracts
 * @invariants
 * - All UIA bounding coordinates are normalized to `[0, 1]` relative to the target window or desktop bounds.
 * - Snapshot node counts are bounded (`<= 500`) and tree depth is capped (`<= 25`).
 * - Element invocations carry an explicit `generation` and `refId` so stale refs fail cleanly.
 * @consumers `UiaComputerUseDriver`, `src-tauri/src/platform/*`
 */

export const uiaNormalizedRectSchema = z.strictObject({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});
export type UiaNormalizedRect = z.infer<typeof uiaNormalizedRectSchema>;

export const uiaNodeSchema = z.strictObject({
  refId: z.string().min(1).max(64),
  name: z.string().max(512),
  controlType: z.string().min(1).max(64),
  automationId: z.string().max(256).optional(),
  value: z.string().max(1024).optional(),
  depth: z.number().int().min(0).max(25),
  interactive: z.boolean(),
  bounds: uiaNormalizedRectSchema,
});
export type UiaNode = z.infer<typeof uiaNodeSchema>;

export const uiaSnapshotSchema = z.strictObject({
  generation: z.number().int().nonnegative(),
  windowTitle: z.string().max(512),
  windowId: z.string().max(128),
  truncated: z.boolean(),
  nodes: z.array(uiaNodeSchema).max(500),
});
export type UiaSnapshot = z.infer<typeof uiaSnapshotSchema>;

export const uiaActionKindSchema = z.enum(['invoke', 'set_value', 'focus']);
export type UiaActionKind = z.infer<typeof uiaActionKindSchema>;

export const uiaActionResultSchema = z.strictObject({
  ok: z.boolean(),
  route: z.enum(['accessibility', 'vision_fallback']),
  refId: z.string().optional(),
  detail: z.string().max(512).optional(),
});
export type UiaActionResult = z.infer<typeof uiaActionResultSchema>;
