/** S2.30 test fixture: synthetic profile-local issue/PR source. No real private content/token. */

export interface AnchoredRead {
  readonly refId: string;
  readonly caret: number;
  readonly ordinal: number;
  readonly attribution: string;
  readonly title: string;
  readonly body: string;
  readonly denied: boolean;
}

export interface GrantState {
  readonly profile: string;
  readonly refId: string;
  readonly principal: string;
}

/** Injected source: opaque refs, synthetic bodies, no URLs or real content. */
export interface PrivateSourcePort {
  issue(refId: string): { title: string; body: string };
  pr(refId: string): { title: string; body: string };
}

export interface AuditSink {
  readonly name: string;
  bytes(): readonly Uint8Array[];
  emitted(): boolean;
}

export const OPAQUE_ISSUE = 'issue:opaque-1';
export const OPAQUE_PR = 'pr:opaque-2';
export const PROFILE_A = 'profile-a';
export const PROFILE_B = 'profile-b';
export const PRINCIPAL = 'principal-local';

/** Synthetic sentinel embedded only in synthetic source bodies, never real data. */
export function syntheticSecret(marker: string): string {
  return `synthetic-private-${marker}`;
}

export function makeSource(marker = 'alpha'): PrivateSourcePort {
  const secret = syntheticSecret(marker);
  return {
    issue(refId) {
      return { title: `Issue ${refId}`, body: `issue body ${secret}` };
    },
    pr(refId) {
      return { title: `PR ${refId}`, body: `pr body ${secret}` };
    },
  };
}

export function silentAudit(name: string): AuditSink {
  const chunks: Uint8Array[] = [];
  return {
    name,
    bytes: () => chunks,
    emitted: () => chunks.length > 0,
  };
}

/** Generic placeholder used after revoke: no private content, same anchors. */
export const DENIED_PLACEHOLDER = '[unavailable]';
