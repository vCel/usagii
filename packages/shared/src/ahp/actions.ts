import { z } from 'zod';

/**
 * @primitive AHP client actions (`AhpClientActionSchema`, `AHP_CLIENT_ACTION_TYPES`)
 * Strict client→host action frames of the AHP upstream contract, discriminated
 * by `type`: `send_turn`, `approve_gate`, `abort_turn`, `toggle_checklist`.
 * @invariants All frames are `z.strictObject` and every accepted action requires
 * a `clientActionId` UUID (ACK correlation); `threadId` is a UUID. Remaining
 * identifiers (`harnessId`, `modelId`, `gateId`, `checklistItemId`) are plain
 * bounded nonblank strings — no format is imposed (e.g. `org/model`,
 * `gate-1`). `abort_turn` carries only `type`, `threadId` and `clientActionId`.
 * Unknown keys, including nested hostile or secret-bearing objects, are
 * rejected at runtime with fixed diagnostics; no field is a free-form secret
 * sink and no schema echoes ephemeral prompt input.
 * @consumers packages/shared/src/index.ts (public barrel); AHP host/ledger and
 * transport phases (S2.x); packages/shared/test/ahp.test.ts.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const ID_REFINE = { message: 'identifier must not be blank' } as const;
const uuid = z.string().regex(UUID_RE);
const boundedId = z
  .string()
  .min(1)
  .max(64)
  .refine((s) => s.trim().length > 0, ID_REFINE);
const prompt = z
  .string()
  .min(1)
  .max(16_384)
  .refine((s) => s.trim().length > 0, ID_REFINE);

export const AHP_CLIENT_ACTION_TYPES = [
  'send_turn',
  'approve_gate',
  'abort_turn',
  'toggle_checklist',
] as const;

export const AhpSendTurnActionSchema = z.strictObject({
  type: z.literal('send_turn'),
  clientActionId: uuid,
  threadId: uuid,
  prompt,
  harnessId: boundedId,
  modelId: boundedId,
});
export type AhpSendTurnAction = z.infer<typeof AhpSendTurnActionSchema>;

export const AhpApproveGateActionSchema = z.strictObject({
  type: z.literal('approve_gate'),
  clientActionId: uuid,
  threadId: uuid,
  gateId: boundedId,
  decision: z.enum(['allow', 'deny', 'allow_for_session']),
});
export type AhpApproveGateAction = z.infer<typeof AhpApproveGateActionSchema>;

export const AhpAbortTurnActionSchema = z.strictObject({
  type: z.literal('abort_turn'),
  clientActionId: uuid,
  threadId: uuid,
});
export type AhpAbortTurnAction = z.infer<typeof AhpAbortTurnActionSchema>;

export const AhpToggleChecklistActionSchema = z.strictObject({
  type: z.literal('toggle_checklist'),
  clientActionId: uuid,
  threadId: uuid,
  checklistItemId: boundedId,
  completed: z.boolean(),
});
export type AhpToggleChecklistAction = z.infer<typeof AhpToggleChecklistActionSchema>;

export const AhpClientActionSchema = z.discriminatedUnion('type', [
  AhpSendTurnActionSchema,
  AhpApproveGateActionSchema,
  AhpAbortTurnActionSchema,
  AhpToggleChecklistActionSchema,
]);
export type AhpClientAction = z.infer<typeof AhpClientActionSchema>;
