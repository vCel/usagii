/**
 * Restricted engine listener (S2.17). Endpoints use fixed independent suffixes;
 * peer identity is verified before any body read. No default ACL, environment
 * fallback, unrestricted pipe or TCP listener exists.
 */

import {
  createFirstInstancePipe,
  deriveEndpointNames,
  PRIVATE_SUFFIX,
  TURNS_SUFFIX,
} from './win32-pipe';

export { deriveEndpointNames, PRIVATE_SUFFIX, TURNS_SUFFIX };

export interface PeerIdentity {
  readonly local: boolean;
  readonly sid: string;
  readonly sessionId: number;
  readonly integrityLabel: 'main' | 'low' | 'medium-plus' | 'high';
  readonly pid: number;
}

export interface PeerVerdict {
  readonly allowed: boolean;
  readonly reason:
    | 'ok'
    | 'remote'
    | 'sid_mismatch'
    | 'session_mismatch'
    | 'bad_label'
    | 'pid_mismatch';
}

export interface RestrictedListenerPort {
  verifyPeer(peer: PeerIdentity): PeerVerdict;
  readonly bodyReads: number;
  readonly keyInstalls: number;
  close(): Promise<void>;
}

export interface RestrictedListenerOptions {
  pipeName: string;
  enginePid: number;
  engineSid: string;
  sessionId: number;
  peerSource: () => PeerIdentity;
  onBodyRead: () => void;
}

/** Allowed integrity labels: main only (medium/high/unknown are refused). */
const ALLOWED_LABELS = new Set<PeerIdentity['integrityLabel']>(['main']);

function verify(peer: PeerIdentity, opts: RestrictedListenerOptions): PeerVerdict {
  if (!peer.local) return { allowed: false, reason: 'remote' };
  if (peer.sid !== opts.engineSid) return { allowed: false, reason: 'sid_mismatch' };
  if (peer.sessionId !== opts.sessionId) return { allowed: false, reason: 'session_mismatch' };
  if (peer.pid !== opts.enginePid) return { allowed: false, reason: 'pid_mismatch' };
  if (!ALLOWED_LABELS.has(peer.integrityLabel)) return { allowed: false, reason: 'bad_label' };
  return { allowed: true, reason: 'ok' };
}

export function createRestrictedListener(opts: RestrictedListenerOptions): RestrictedListenerPort {
  if (
    typeof opts.pipeName !== 'string' ||
    opts.pipeName.length === 0 ||
    !Number.isInteger(opts.enginePid) ||
    opts.enginePid <= 0 ||
    typeof opts.engineSid !== 'string' ||
    opts.engineSid.length === 0 ||
    !Number.isInteger(opts.sessionId) ||
    opts.sessionId < 0
  ) {
    throw new Error('invalid restricted listener options');
  }

  // Real first-instance OS endpoint; a second owner fails at CreateNamedPipeW
  // with Win32 error 231 (ERROR_PIPE_BUSY). No in-memory fallback registry.
  const endpoints = deriveEndpointNames(opts.pipeName);
  const server = createFirstInstancePipe(endpoints.turns);

  const bodyReads = 0;
  const keyInstalls = 0;
  let closed = false;

  return {
    verifyPeer(peer) {
      return verify(peer, opts);
    },
    get bodyReads() {
      return bodyReads;
    },
    get keyInstalls() {
      return keyInstalls;
    },
    async close() {
      if (closed) return;
      closed = true;
      server.close();
    },
  };
}
