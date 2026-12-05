/**
 * Test-facing entry point for the additive durable v1 wire contract.
 * The canonical implementation lives in `turn-protocol.ts`; this module only
 * re-exports it under the path used by the committed S2.10 contract test.
 */
export {
  DURABLE_MESSAGE_TYPES,
  type DurableMessage,
  decodeMessage,
  durableMessageSchema,
  ERROR_CODES,
  encodeMessage,
  isRelativeWorktreePath,
  REWIND_FILE_LIST_CAP,
} from './turn-protocol';
