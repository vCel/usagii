import { z } from 'zod';

/**
 * @primitive AHP envelope, ACK & handshake schemas (`AhpEnvelopeSchema`,
 * `AhpPublicPayloadSchema`, `AhpAckSchema`, `AhpAckStatusSchema`,
 * `AhpHandshakeRequestSchema`, `AhpHandshakeResponseSchema`)
 * Server→client event envelopes, the optional action ACK and the connection
 * handshake pair of the AHP upstream contract for tauri-desktop, mobile-web and
 * bot clients.
 * @invariants Sequence values are canonical unsigned decimal strings within the
 * signed SQLite int64 range (max `9223372036854775807`); envelope `serverSeq`
 * is strictly positive while handshake cursors may be `0` as the "from start"
 * sentinel, never an event sequence. `threadId` and `clientActionId` are
 * UUID-shaped; `clientId`, `connectionId` and payload `gateId` are plain
 * bounded nonblank strings. The envelope payload is a closed allowlisted typed
 * union (gate, ephemeral, turn and checklist status plus a minimal
 * `action.result` marker — status-only, no echoed input or error text) with no
 * raw passthrough. ACK error codes are the exact closed enum
 * `AHP_ERROR_CODES` and the optional `errorReason` may only be a fixed safe
 * message from `AHP_ERROR_REASONS` (one per code, in order), so internal
 * reasons can never become arbitrary secret carriers. `AhpAckStatusSchema` is
 * only the `ok`|`rejected` status enum; the full frame is `AhpAckSchema`, which
 * may ride embedded in the envelope's optional `ack` field or standalone.
 * Every frame is a `z.strictObject`: extra and nested unknown fields fail
 * validation. No generic parser is exported — outbound validation happens
 * through `AhpEnvelopeSchema` itself.
 * @consumers packages/shared/src/index.ts (public barrel); AHP host/ledger,
 * replay and transport phases (S2.x); packages/shared/test/ahp.test.ts.
 */

const MAX_I64 = 9_223_372_036_854_775_807n;
const CURSOR_RE = /^(?:0|[1-9][0-9]{0,18})$/;
const SEQ_RE = /^[1-9][0-9]{0,18}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const REFINE_MSG = { message: 'invalid ahp sequence' } as const;
const ID_REFINE = { message: 'identifier must not be blank' } as const;
// Zod v4 runs every check even after an earlier one fails, so the refine must
// tolerate strings the regex already rejected instead of letting BigInt throw.
const fitsI64 = (s: string): boolean => {
  try {
    return BigInt(s) <= MAX_I64;
  } catch {
    return false;
  }
};
const uuid = z.string().regex(UUID_RE);
const boundedId = z
  .string()
  .min(1)
  .max(64)
  .refine((s) => s.trim().length > 0, ID_REFINE);
const ahpCursor = z.string().regex(CURSOR_RE).refine(fitsI64, REFINE_MSG);
const ahpServerSeq = z.string().regex(SEQ_RE).refine(fitsI64, REFINE_MSG);

export const AHP_CLIENT_TYPES = ['tauri-desktop', 'mobile-web', 'bot'] as const;
export type AhpClientType = (typeof AHP_CLIENT_TYPES)[number];

export const AhpHandshakeRequestSchema = z.strictObject({
  clientType: z.enum(AHP_CLIENT_TYPES),
  clientId: boundedId,
  lastServerSeq: ahpCursor.optional(),
});
export type AhpHandshakeRequest = z.infer<typeof AhpHandshakeRequestSchema>;

export const AhpHandshakeResponseSchema = z.strictObject({
  connectionId: boundedId,
  currentServerSeq: ahpCursor,
  oldestRetainedSeq: ahpCursor,
  needsFullReload: z.boolean(),
});
export type AhpHandshakeResponse = z.infer<typeof AhpHandshakeResponseSchema>;

export const AHP_ERROR_CODES = [
  'CONFLICT_STALE_ACTION',
  'MUTEX_LOCKED',
  'INVALID_PERMISSIONS',
  'THREAD_NOT_FOUND',
  'INTERNAL_ERROR',
] as const;
export type AhpErrorCode = (typeof AHP_ERROR_CODES)[number];
export const AhpErrorCodeSchema = z.enum(AHP_ERROR_CODES);

/** Fixed safe messages, one per `AHP_ERROR_CODES` entry in the same order. */
export const AHP_ERROR_REASONS = [
  'stale action replay',
  'mutex contention',
  'insufficient permissions',
  'thread not found',
  'internal host error',
] as const;
export type AhpErrorReason = (typeof AHP_ERROR_REASONS)[number];
export const AhpErrorReasonSchema = z.enum(AHP_ERROR_REASONS);

/** The acknowledgment outcome value only; the full frame is `AhpAckSchema`. */
export const AhpAckStatusSchema = z.enum(['ok', 'rejected']);
export type AhpAckStatus = z.infer<typeof AhpAckStatusSchema>;

/** Full ACK frame (embedded in an envelope's `ack` or standalone), discriminated by status. */
export const AhpAckSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ok'), clientActionId: uuid }),
  z.strictObject({
    status: z.literal('rejected'),
    clientActionId: uuid,
    errorCode: AhpErrorCodeSchema,
    errorReason: AhpErrorReasonSchema.optional(),
  }),
]);
export type AhpAck = z.infer<typeof AhpAckSchema>;

export const AhpGateStatusPayloadSchema = z.strictObject({
  kind: z.literal('gate.status'),
  gateId: boundedId,
  status: z.enum(['pending', 'approved', 'denied']),
});
export type AhpGateStatusPayload = z.infer<typeof AhpGateStatusPayloadSchema>;

export const AhpEphemeralStatusPayloadSchema = z.strictObject({
  kind: z.literal('ephemeral.status'),
  status: z.enum(['pending', 'running', 'settled', 'failed', 'aborted']),
});
export type AhpEphemeralStatusPayload = z.infer<typeof AhpEphemeralStatusPayloadSchema>;

/**
 * Why a turn ended, as a closed code (never free text): `user_abort` (stop/abort requested),
 * `error` (adapter or harness failure), `interrupted` (e.g. auth required or engine restart),
 * `completed`. Lets clients tell a crash or expired key apart from a user cancellation even
 * though both end as `aborted`.
 */
export const AHP_TURN_END_REASONS = ['completed', 'user_abort', 'error', 'interrupted'] as const;
export type AhpTurnEndReason = (typeof AHP_TURN_END_REASONS)[number];

export const AhpTurnStatusPayloadSchema = z
  .strictObject({
    kind: z.literal('turn.status'),
    status: z.enum(['started', 'aborted', 'completed']),
    /** Engine turn id when known. */
    turnId: uuid.optional(),
    /** Only on `aborted`/`completed`. */
    endReason: z.enum(AHP_TURN_END_REASONS).optional(),
  })
  .refine((p) => p.status !== 'started' || p.endReason === undefined, {
    message: 'started turns have no end reason',
  });
export type AhpTurnStatusPayload = z.infer<typeof AhpTurnStatusPayloadSchema>;

export const AhpChecklistStatusPayloadSchema = z.strictObject({
  kind: z.literal('checklist.status'),
  checklistItemId: boundedId,
  completed: z.boolean(),
});
export type AhpChecklistStatusPayload = z.infer<typeof AhpChecklistStatusPayloadSchema>;

/** Minimal ACK outcome marker; rejection detail lives only in the ACK frame. */
export const AhpActionResultPayloadSchema = z.strictObject({
  kind: z.literal('action.result'),
});
export type AhpActionResultPayload = z.infer<typeof AhpActionResultPayloadSchema>;

export const AhpPublicPayloadSchema = z.discriminatedUnion('kind', [
  AhpGateStatusPayloadSchema,
  AhpEphemeralStatusPayloadSchema,
  AhpTurnStatusPayloadSchema,
  AhpChecklistStatusPayloadSchema,
  AhpActionResultPayloadSchema,
]);
export type AhpPublicPayload = z.infer<typeof AhpPublicPayloadSchema>;

export const AhpEnvelopeSchema = z.strictObject({
  serverSeq: ahpServerSeq,
  threadId: uuid,
  timestamp: z.int().nonnegative(),
  payload: AhpPublicPayloadSchema,
  ack: AhpAckSchema.optional(),
});

/** Validated event envelope whose payload is narrowed to one allowlisted kind. */
export interface AhpEnvelope<T extends AhpPublicPayload = AhpPublicPayload> {
  serverSeq: string;
  threadId: string;
  timestamp: number;
  payload: T;
  ack?: AhpAck;
}
