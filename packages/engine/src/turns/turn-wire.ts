/** Test-facing entry point; canonical implementation is in src/turns/wire.ts. */

export type {
  BoundContext,
  DispatcherOptions,
  DispatcherPort,
  DurableServicePort,
  LegacyListenerPort,
  ListenerPort,
} from './wire';
export {
  createDurableDispatcher,
  MAX_REPLY_BYTES,
  MAX_REQUEST_BYTES,
} from './wire';
