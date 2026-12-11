/**
 * Memory-only private credential receiver (S2.17). One validated submission per
 * connection; the key lives only in this process, never in Worker RPC, logs or
 * environment. Status bytes are the only acknowledgement.
 */

export const VERSION_BYTE = 1 as const;
export const MAX_FRAME_BYTES = 512 as const;
export const STATUS_ACCEPTED = 0 as const;
export const STATUS_REJECTED = 1 as const;

/** Provider-scoped frame (D5): `[2, op, idLen, ...id, len_lo, len_hi, ...key]`. */
export const PROVIDER_VERSION_BYTE = 2 as const;
export const PROVIDER_OP_SET = 1 as const;
export const PROVIDER_OP_REMOVE = 2 as const;
export const GENUI_OP_STAGE = 3 as const;
export const MAX_PROVIDER_ID_BYTES = 64 as const;
export const MAX_PROVIDER_FRAME_BYTES = 3 + MAX_PROVIDER_ID_BYTES + 2 + MAX_FRAME_BYTES;
export const GENUI_INPUT_REF_RE = /^genui:[0-9a-f]{32}$/;
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

export interface ProviderKeyFrame {
  readonly op: 'set' | 'remove' | 'stage-genui';
  readonly providerId: string;
  /** Copy of the key bytes for `set`; null for `remove`. */
  readonly key: Uint8Array | null;
}

/**
 * Total byte length the provider frame at the head of `buf` declares, `null` when more bytes are
 * needed to know, or `-1` when the header is already invalid.
 */
export function providerFrameLength(buf: Uint8Array): number | null {
  if (buf.length < 3) return null;
  const idLen = buf[2] ?? 0;
  if (idLen < 1 || idLen > MAX_PROVIDER_ID_BYTES) return -1;
  if (buf.length < 3 + idLen + 2) return null;
  const declared = (buf[3 + idLen] ?? 0) | ((buf[4 + idLen] ?? 0) << 8);
  if (declared > MAX_FRAME_BYTES) return -1;
  return 3 + idLen + 2 + declared;
}

export function parseProviderKeyFrame(frame: Uint8Array): ProviderKeyFrame | null {
  if (frame[0] !== PROVIDER_VERSION_BYTE) return null;
  const op = frame[1];
  if (op !== PROVIDER_OP_SET && op !== PROVIDER_OP_REMOVE && op !== GENUI_OP_STAGE) return null;
  if (providerFrameLength(frame) !== frame.length) return null;
  const idLen = frame[2] ?? 0;
  const providerId = new TextDecoder().decode(frame.subarray(3, 3 + idLen));
  if (!(op === GENUI_OP_STAGE ? GENUI_INPUT_REF_RE : PROVIDER_ID_RE).test(providerId)) return null;
  const declared = (frame[3 + idLen] ?? 0) | ((frame[4 + idLen] ?? 0) << 8);
  const body = frame.subarray(5 + idLen);
  if (op === PROVIDER_OP_REMOVE) {
    return declared === 0 ? { op: 'remove', providerId, key: null } : null;
  }
  if (declared < 1) return null;
  for (const byte of body) {
    if (byte < 0x21 || byte > 0x7e) return null;
  }
  return { op: op === GENUI_OP_STAGE ? 'stage-genui' : 'set', providerId, key: body.slice() };
}

export interface CredentialReceiverPort {
  submit(frame: Uint8Array): { status: 0 | 1 };
  hasKey(): boolean;
  readonly installedKeyLength: number;
  readonly releases: number;
  shutdown(): Promise<void>;
}

export interface CredentialReceiverOptions {
  onRelease?: () => void;
  deadlineMs?: number;
}

/** Strict private frame: version byte, uint16 LE length, 1-512 printable ASCII bytes without spaces. */
export function parsePrivateFrame(frame: Uint8Array): Uint8Array | null {
  if (frame.length < 3) return null;
  if (frame[0] !== VERSION_BYTE) return null;
  const declared = (frame[1] ?? 0) | ((frame[2] ?? 0) << 8);
  if (declared < 1 || declared > MAX_FRAME_BYTES) return null;
  if (frame.length !== 3 + declared) return null;
  const body = frame.subarray(3);
  for (const byte of body) {
    // Printable ASCII (0x21-0x7E), explicitly excluding space (0x20).
    if (byte < 0x21 || byte > 0x7e) return null;
  }
  return body;
}

export function createCredentialReceiver(
  options: CredentialReceiverOptions = {},
): CredentialReceiverPort {
  let installed: Uint8Array | undefined;
  let submitted = false;
  let releases = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const release = (): void => {
    if (installed) installed.fill(0);
    installed = undefined;
  };

  if (options.deadlineMs !== undefined) {
    timer = setTimeout(() => {
      release();
      releases++;
      options.onRelease?.();
    }, options.deadlineMs);
    timer.unref?.();
  }

  return {
    submit(frame) {
      if (closed || submitted) return { status: STATUS_REJECTED };
      submitted = true;
      const body = parsePrivateFrame(frame);
      if (!body) return { status: STATUS_REJECTED };
      // Atomic replacement only after the whole frame validates.
      installed = body.slice();
      return { status: STATUS_ACCEPTED };
    },
    hasKey() {
      return installed !== undefined && installed.length > 0;
    },
    get installedKeyLength() {
      return installed?.length ?? 0;
    },
    get releases() {
      return releases;
    },
    async shutdown() {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      if (installed) {
        release();
        releases++;
        options.onRelease?.();
      } else {
        // Deadline release already counted; emit once for observability only if
        // nothing was released yet.
        if (releases === 0) {
          releases++;
          options.onRelease?.();
        }
      }
    },
  };
}
