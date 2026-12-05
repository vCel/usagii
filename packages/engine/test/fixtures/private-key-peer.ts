/**
 * S2.19 test fixture: test-owned child peer that drives the real TypeScript
 * restricted receiver through a controllable port. No WebView, no real key, no
 * credential bytes printed. The Rust test owns this process; it never installs
 * a production invoke during the RED step.
 */

export interface PeerIdentity {
  readonly pid: number;
  readonly sid: string;
  readonly sessionId: number;
  readonly integrityLabel: 'main' | 'low' | 'medium-plus' | 'high';
}

export interface PrivateFrame {
  readonly version: 1;
  /** Little-endian unsigned 16-bit length of the body. */
  readonly length: number;
  /** Printable ASCII 0x21-0x7E only; never logged. */
  readonly body: string;
}

export interface ReceiverPort {
  isEmpty(): boolean;
  /** Returns only a fixed status byte: 0 accepted, 1 rejected. */
  submit(frame: Uint8Array): 0 | 1;
  shutdown(): Promise<void>;
}

export interface PeerOutcome {
  readonly status: 0 | 1;
  readonly reachedReceiver: boolean;
  readonly promptCalls: number;
}

/** Builds a strict private frame; rejects malformed input without echoing it. */
export function makePrivateFrame(body: string): Uint8Array | null {
  const bytes = new TextEncoder().encode(body);
  if (bytes.length < 1 || bytes.length > 512) return null;
  if (bytes.some((b) => b < 0x21 || b > 0x7e)) return null;
  const frame = new Uint8Array(3 + bytes.length);
  frame[0] = 1;
  frame[1] = bytes.length & 0xff;
  frame[2] = (bytes.length >> 8) & 0xff;
  frame.set(bytes, 3);
  return frame;
}

/** Drives one submission and reports only a code — never the secret body. */
export function runPeer(receiver: ReceiverPort, peer: PeerIdentity, body: string): PeerOutcome {
  if (peer.integrityLabel !== 'main') {
    return { status: 1, reachedReceiver: false, promptCalls: 0 };
  }
  const frame = makePrivateFrame(body);
  if (!frame) {
    return { status: 1, reachedReceiver: true, promptCalls: 0 };
  }
  const status = receiver.submit(frame);
  return { status, reachedReceiver: true, promptCalls: 0 };
}
