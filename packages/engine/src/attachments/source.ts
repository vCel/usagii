/** Opaque private issue/PR source port. No provider token, OAuth or URLs. */

export interface PrivateSourcePort {
  issue(refId: string): { title: string; body: string };
  pr(refId: string): { title: string; body: string };
}

export interface AuditSink {
  readonly name: string;
  bytes(): readonly Uint8Array[];
  emitted(): boolean;
}

export const DENIED_PLACEHOLDER = '[unavailable]';

/** True for opaque issue/PR refs; URLs and raw paths are never accepted. */
export function isOpaqueRef(refId: string): boolean {
  return /^(issue|pr):[A-Za-z0-9._:-]{1,64}$/.test(refId);
}

export class AttachmentDeniedError extends Error {
  readonly code = 'not_found';

  constructor() {
    super('not_found');
    this.name = 'AttachmentDeniedError';
  }
}
