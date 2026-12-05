import type { PairedClientMode, PairedClientPlatform, PairedClientRecord } from '@usagii/shared';

export interface PairRequest {
  readonly clientId: string;
  readonly deviceName: string;
  readonly platform: PairedClientPlatform;
  readonly mode: PairedClientMode;
  readonly pairingCode: string;
  readonly confirmLocal: boolean;
  readonly relayKeyFingerprint: string;
  readonly allowedScopes: readonly string[];
}

export class PairingCoordinator {
  private readonly consumedCodes: Set<string>;

  constructor() {
    this.consumedCodes = new Set<string>();
  }

  validatePair(req: PairRequest): { ok: true } | { ok: false; blocker: string } {
    if (!req.confirmLocal) {
      return { ok: false, blocker: 'local_confirmation_required' };
    }
    const lowerName = req.deviceName.toLowerCase();
    if (
      lowerName.includes('http://') ||
      lowerName.includes('https://') ||
      lowerName.includes('wss://')
    ) {
      return { ok: false, blocker: 'tunnel_url_not_identity' };
    }
    if (req.pairingCode.trim().length < 4 || this.consumedCodes.has(req.pairingCode)) {
      return { ok: false, blocker: 'pairing_code_invalid_or_reused' };
    }
    this.consumedCodes.add(req.pairingCode);
    return { ok: true };
  }

  authorizeCommand(
    client: PairedClientRecord | null,
    scope: string,
  ): { allowed: true } | { allowed: false; blocker: string } {
    if (!client?.active) {
      return { allowed: false, blocker: 'client_revoked_or_unknown' };
    }
    if (client.mode !== 'authorized_control') {
      return { allowed: false, blocker: 'read_only_mirror_cannot_control' };
    }
    if (!client.allowedScopes.includes(scope) && !client.allowedScopes.includes('*')) {
      return { allowed: false, blocker: 'scope_denied' };
    }
    return { allowed: true };
  }
}
