import type {
  ComputerUseActionKind,
  ComputerUseCapability,
  ComputerUseLease,
} from '@usagii/shared';

export interface ComputerUsePreviewInput {
  readonly principalId: string;
  readonly windowId: string;
  readonly foregroundWindowId: string;
  readonly desktopLocked: boolean;
  readonly isRemoteWorker: boolean;
  readonly capability: ComputerUseCapability;
  readonly actionKind: ComputerUseActionKind;
  readonly previewDigest: string;
  readonly previewCapturedAtMs: number;
  readonly maxPreviewAgeMs: number;
  readonly execute: boolean;
}

export interface ComputerUseGrantLookup {
  readonly grantId: string;
  readonly allowedActions: readonly ComputerUseActionKind[];
  readonly active: boolean;
}

const SHORT_LEASE_TTL_MS = 5_000;

/**
 * Serializes short-lived computer-use leases across independent `browser`, `screenshots`,
 * and `native_input` capabilities while enforcing foreground, desktop-lock, and freshness checks.
 */
export class ComputerUseBroker {
  private activeLease: ComputerUseLease | null = null;
  private leaseCounter = 0;

  getActiveLease(): ComputerUseLease | null {
    return this.activeLease;
  }

  private nextLeaseId(): string {
    this.leaseCounter += 1;
    return `lease-${String(this.leaseCounter)}`;
  }

  private denyLease(
    input: ComputerUsePreviewInput,
    grantId: string,
    blocker: string,
    now: number,
  ): { readonly allowed: false; readonly lease: ComputerUseLease } {
    return {
      allowed: false,
      lease: {
        leaseId: this.nextLeaseId(),
        grantId,
        windowId: input.windowId,
        actionKind: input.actionKind,
        previewDigest: input.previewDigest,
        status: 'denied',
        blocker,
        expiresAt: now,
        updatedAt: now,
      },
    };
  }

  evaluateAndRun(
    input: ComputerUsePreviewInput,
    grant: ComputerUseGrantLookup | null,
    now: number,
  ): { readonly allowed: boolean; readonly lease: ComputerUseLease } {
    const grantId = grant?.grantId ?? 'grant-missing';

    if (input.isRemoteWorker) {
      return this.denyLease(input, grantId, 'remote_host_input_denied', now);
    }
    if (input.desktopLocked) {
      return this.denyLease(input, grantId, 'secure_desktop_blocked', now);
    }
    if (!grant || !grant.active || !grant.allowedActions.includes(input.actionKind)) {
      return this.denyLease(input, grantId, 'grant_denied', now);
    }
    if (input.foregroundWindowId !== input.windowId) {
      if (this.activeLease !== null && this.activeLease.windowId === input.windowId) {
        this.activeLease = null;
      }
      return this.denyLease(input, grantId, 'window_mismatch', now);
    }
    if (now - input.previewCapturedAtMs > input.maxPreviewAgeMs) {
      return this.denyLease(input, grantId, 'stale_preview', now);
    }

    if (this.activeLease !== null && this.activeLease.expiresAt > now) {
      const samePreviewTarget =
        this.activeLease.windowId === input.windowId &&
        this.activeLease.previewDigest === input.previewDigest &&
        this.activeLease.status === 'preview' &&
        input.execute;
      if (!samePreviewTarget) {
        return this.denyLease(input, grantId, 'lease_busy', now);
      }
    }

    const lease: ComputerUseLease = {
      leaseId:
        input.execute && this.activeLease?.status === 'preview'
          ? this.activeLease.leaseId
          : this.nextLeaseId(),
      grantId: grant.grantId,
      windowId: input.windowId,
      actionKind: input.actionKind,
      previewDigest: input.previewDigest,
      status: input.execute ? 'executed' : 'preview',
      blocker: null,
      expiresAt: now + SHORT_LEASE_TTL_MS,
      updatedAt: now,
    };

    this.activeLease = input.execute ? null : lease;
    return { allowed: true, lease };
  }

  abortActiveLease(reason: string, now: number): ComputerUseLease | null {
    if (this.activeLease === null) {
      return null;
    }
    const aborted: ComputerUseLease = {
      ...this.activeLease,
      status: 'aborted',
      blocker: reason,
      expiresAt: now,
      updatedAt: now,
    };
    this.activeLease = null;
    return aborted;
  }
}
