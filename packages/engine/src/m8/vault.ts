import type { VaultHandleRecord } from '@usagii/shared';

export class VaultError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
  }
}

const OFFICIAL_LOGIN_PATTERN = /official[_-]?cli|subscription[_-]?login/i;

/**
 * Holds entered vault bytes solely in volatile engine memory, zeroes buffers immediately on
 * single-use consumption, revocation, expiry, or shutdown, and refuses official CLI login fields.
 */
export class VaultBroker {
  private readonly buffers = new Map<string, Uint8Array>();
  private readonly knownCanaryValues = new Set<string>();
  private readonly decoder = new TextDecoder();

  validateCreateRequest(input: {
    readonly handleId: string;
    readonly label: string;
    readonly purpose: string;
    readonly consumerId: string;
    readonly consumerKind: VaultHandleRecord['consumerKind'];
    readonly envVarName: string;
    readonly targetEnv: 'windows' | 'wsl';
    readonly ttlMs: number;
    readonly now: number;
  }): VaultHandleRecord {
    if (
      OFFICIAL_LOGIN_PATTERN.test(input.consumerId) ||
      OFFICIAL_LOGIN_PATTERN.test(input.label) ||
      OFFICIAL_LOGIN_PATTERN.test(input.purpose)
    ) {
      throw new VaultError('official_cli_login_forbidden');
    }
    return {
      handleId: input.handleId,
      label: input.label,
      purpose: input.purpose,
      consumerId: input.consumerId,
      consumerKind: input.consumerKind,
      envVarName: input.envVarName,
      targetEnv: input.targetEnv,
      disableRawRecording: true,
      status: 'pending',
      expiresAt: input.now + input.ttlMs,
      createdAt: input.now,
      updatedAt: input.now,
    };
  }

  /** Stores an owned mutable copy of secret bytes in memory; zeroes caller buffer after copying. */
  submitLocalBytes(handleId: string, bytes: Uint8Array, handle: VaultHandleRecord | null): void {
    if (!handle || handle.status !== 'pending') {
      bytes.fill(0);
      throw new VaultError(handle ? `handle_${handle.status}` : 'handle_not_found');
    }
    const existing = this.buffers.get(handleId);
    if (existing) {
      existing.fill(0);
    }
    const owned = new Uint8Array(bytes.length);
    owned.set(bytes);
    bytes.fill(0);
    this.buffers.set(handleId, owned);
    const decoded = this.decoder.decode(owned);
    if (decoded.length >= 4) {
      this.knownCanaryValues.add(decoded);
    }
  }

  hasLiveBuffer(handleId: string): boolean {
    return this.buffers.has(handleId);
  }

  consumeOnceForChildLaunch(
    handle: VaultHandleRecord | null,
    consumerId: string,
    now: number,
  ): {
    readonly env: Record<string, string>;
    readonly disableRawRecording: true;
    readonly updatedHandle: VaultHandleRecord;
  } {
    if (!handle) {
      throw new VaultError('handle_not_found');
    }
    if (handle.status === 'consumed') {
      throw new VaultError('handle_already_consumed');
    }
    if (handle.status === 'revoked') {
      throw new VaultError('handle_revoked');
    }
    if (now > handle.expiresAt || handle.status === 'expired') {
      this.zeroAndDelete(handle.handleId);
      throw new VaultError('handle_expired');
    }
    if (handle.consumerId !== consumerId) {
      throw new VaultError('consumer_mismatch');
    }
    const buf = this.buffers.get(handle.handleId);
    if (!buf) {
      throw new VaultError('vault_bytes_not_entered');
    }
    const plain = this.decoder.decode(buf);
    this.zeroAndDelete(handle.handleId);

    const updatedHandle: VaultHandleRecord = {
      ...handle,
      status: 'consumed',
      updatedAt: now,
    };
    return {
      env: { [handle.envVarName]: plain },
      disableRawRecording: true,
      updatedHandle,
    };
  }

  revokeHandle(handle: VaultHandleRecord | null, now: number): VaultHandleRecord | null {
    this.zeroAndDelete(handle?.handleId ?? '');
    if (!handle) return null;
    return {
      ...handle,
      status: handle.status === 'consumed' ? 'consumed' : 'revoked',
      updatedAt: now,
    };
  }

  /** Defense-in-depth scrubbing alongside `disableRawRecording: true`. */
  scrubText(text: string): string {
    let sanitized = text;
    for (const secretValue of this.knownCanaryValues) {
      if (sanitized.includes(secretValue)) {
        sanitized = sanitized.replaceAll(secretValue, '[REDACTED]');
      }
    }
    return sanitized;
  }

  clearAll(): void {
    for (const buf of this.buffers.values()) {
      buf.fill(0);
    }
    this.buffers.clear();
  }

  private zeroAndDelete(handleId: string): void {
    const buf = this.buffers.get(handleId);
    if (buf) {
      buf.fill(0);
      this.buffers.delete(handleId);
    }
  }
}
