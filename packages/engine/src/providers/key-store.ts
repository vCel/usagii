/** Provider id of the built-in OpenRouter provider; keeps the legacy v1 key frame working. */
export const OPENROUTER_PROVIDER_ID = 'openrouter';

/**
 * Memory-only API keys by provider id (D5). Keys arrive over the private secret channel and are
 * never written to SQLite, logs, protocol frames or child environments except the explicit
 * per-launch overlay. Every replaced or removed copy is zeroed.
 */
export class ProviderKeyStore {
  private readonly keys = new Map<string, Uint8Array>();

  /** Stores a copy of `bytes` for `providerId`, zeroing any previous key. */
  set(providerId: string, bytes: Uint8Array): boolean {
    if (providerId.length === 0 || bytes.length === 0) return false;
    this.remove(providerId);
    // A fresh Uint8Array copies; Buffer#slice would alias the caller's memory, which the private
    // channel zeroes right after this call.
    this.keys.set(providerId, new Uint8Array(bytes));
    return true;
  }

  remove(providerId: string): boolean {
    const existing = this.keys.get(providerId);
    if (!existing) return false;
    existing.fill(0);
    this.keys.delete(providerId);
    return true;
  }

  has(providerId: string): boolean {
    const key = this.keys.get(providerId);
    return key !== undefined && key.length > 0;
  }

  /** Decodes the key on demand; callers must not log or persist the returned string. */
  get(providerId: string): string | undefined {
    const key = this.keys.get(providerId);
    if (!key || key.length === 0) return undefined;
    return new TextDecoder().decode(key);
  }

  clear(): void {
    for (const key of this.keys.values()) key.fill(0);
    this.keys.clear();
  }
}
