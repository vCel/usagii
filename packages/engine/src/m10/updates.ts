import { createHash, verify } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROTOCOL_VERSION, type UpdateStageRecord } from '@usagii/shared';

export interface UpdateStageInput {
  readonly updateId: string;
  readonly targetVersion: string;
  readonly protocolVersion: number;
  readonly artifactBytesBase64: string;
  readonly artifactSha256: string;
  readonly signatureBase64: string;
  readonly publicKeyPem: string;
  readonly activeJobCount: number;
  readonly deferUntilDrain: boolean;
}

export interface UpdateStageOutcome {
  readonly updateState: UpdateStageRecord;
  readonly allowed: boolean;
  readonly blocker: string | null;
}

export function buildUpdateManifestPayload(
  updateId: string,
  targetVersion: string,
  protocolVersion: number,
  artifactSha256: string,
): Buffer {
  return Buffer.from(
    `${updateId}\n${targetVersion}\n${protocolVersion}\n${artifactSha256}`,
    'utf8',
  );
}

export function negotiateProtocolVersion(clientProtocolVersion: number):
  | { readonly compatible: true; readonly protocolVersion: number }
  | {
      readonly compatible: false;
      readonly blocker: string;
      readonly serverProtocolVersion: number;
    } {
  if (clientProtocolVersion === PROTOCOL_VERSION) {
    return { compatible: true, protocolVersion: PROTOCOL_VERSION };
  }
  return {
    compatible: false,
    blocker:
      clientProtocolVersion < PROTOCOL_VERSION
        ? 'client_protocol_too_old'
        : 'client_protocol_unsupported',
    serverProtocolVersion: PROTOCOL_VERSION,
  };
}

/**
 * Verifies Ed25519 signatures, artifact SHA-256 digests, paired protocol versions,
 * and active-job drain policies before staging an update payload.
 */
export class UpdateStager {
  private readonly stageDir: string;
  private readonly now: () => number;
  private state: UpdateStageRecord | null = null;

  constructor(options: { readonly stageDir: string; readonly now?: () => number }) {
    this.stageDir = options.stageDir;
    this.now = options.now ?? Date.now;
  }

  getState(): UpdateStageRecord | null {
    return this.state;
  }

  stage(input: UpdateStageInput): UpdateStageOutcome {
    const bytes = Buffer.from(input.artifactBytesBase64, 'base64');
    const actualSha = createHash('sha256').update(bytes).digest('hex');

    const fail = (blocker: string): UpdateStageOutcome => {
      const rejected: UpdateStageRecord = {
        updateId: input.updateId,
        targetVersion: input.targetVersion,
        protocolVersion: input.protocolVersion,
        artifactSha256: input.artifactSha256,
        status: 'rejected',
        blocker,
        activeJobCount: input.activeJobCount,
        stagedPath: null,
        updatedAt: this.now(),
      };
      this.state = rejected;
      return { updateState: rejected, allowed: false, blocker };
    };

    if (actualSha !== input.artifactSha256) {
      return fail('digest_mismatch');
    }

    const compat = negotiateProtocolVersion(input.protocolVersion);
    if (!compat.compatible) {
      return fail('protocol_version_mismatch');
    }

    let sigOk = false;
    try {
      const payload = buildUpdateManifestPayload(
        input.updateId,
        input.targetVersion,
        input.protocolVersion,
        input.artifactSha256,
      );
      const sig = Buffer.from(input.signatureBase64, 'base64');
      sigOk = verify(null, payload, input.publicKeyPem, sig);
    } catch {
      sigOk = false;
    }

    if (!sigOk) {
      return fail('invalid_signature');
    }

    if (input.activeJobCount > 0) {
      if (!input.deferUntilDrain) {
        return fail('active_jobs_running');
      }
      const deferred: UpdateStageRecord = {
        updateId: input.updateId,
        targetVersion: input.targetVersion,
        protocolVersion: input.protocolVersion,
        artifactSha256: input.artifactSha256,
        status: 'deferred_until_drain',
        blocker: null,
        activeJobCount: input.activeJobCount,
        stagedPath: null,
        updatedAt: this.now(),
      };
      this.state = deferred;
      return { updateState: deferred, allowed: true, blocker: null };
    }

    mkdirSync(this.stageDir, { recursive: true });
    const stagedPath = join(this.stageDir, `${input.updateId}-${input.targetVersion}.bin`);
    writeFileSync(stagedPath, bytes);
    const staged: UpdateStageRecord = {
      updateId: input.updateId,
      targetVersion: input.targetVersion,
      protocolVersion: input.protocolVersion,
      artifactSha256: input.artifactSha256,
      status: 'staged',
      blocker: null,
      activeJobCount: 0,
      stagedPath,
      updatedAt: this.now(),
    };
    this.state = staged;
    return { updateState: staged, allowed: true, blocker: null };
  }
}
