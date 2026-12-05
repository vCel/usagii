/** Test-facing entry point; canonical implementation is in src/ipc/restricted-pipe.ts. */

export type { PeerIdentity, PeerVerdict, RestrictedListenerPort } from '../ipc/restricted-pipe';
export {
  createRestrictedListener,
  deriveEndpointNames,
  PRIVATE_SUFFIX,
  TURNS_SUFFIX,
} from '../ipc/restricted-pipe';
