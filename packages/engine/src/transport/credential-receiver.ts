/** Test-facing entry point; canonical implementation is in src/ipc/private-key.ts. */

export type { CredentialReceiverOptions, CredentialReceiverPort } from '../ipc/private-key';
export {
  createCredentialReceiver,
  MAX_FRAME_BYTES,
  parsePrivateFrame,
  STATUS_ACCEPTED,
  STATUS_REJECTED,
  VERSION_BYTE,
} from '../ipc/private-key';
