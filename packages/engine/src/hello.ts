import { statSync } from 'node:fs';
import { type Message, PROTOCOL_VERSION } from '@usagii/shared';

declare const USAGII_BUILD_ID: string;
declare const USAGII_STANDALONE: boolean;

/** Engine build version reported in the handshake. */
export const ENGINE_VERSION = '0.1.0';

function resolveBuildStamp(): string {
  if (typeof USAGII_BUILD_ID !== 'undefined') return USAGII_BUILD_ID;
  if (
    (typeof USAGII_STANDALONE !== 'undefined' && USAGII_STANDALONE) ||
    Bun.main.startsWith('B:/~BUN/root/') ||
    Bun.main.startsWith('/$bunfs/root/')
  ) {
    return String(statSync(process.execPath).mtimeMs);
  }
  return 'dev';
}

const buildStamp = resolveBuildStamp();

/** The engine's reply to a client `hello`. */
export function helloAck(id: string, pid: number): Message {
  return {
    v: PROTOCOL_VERSION,
    id,
    type: 'hello.ack',
    payload: { engineVersion: ENGINE_VERSION, pid, buildStamp },
  };
}
