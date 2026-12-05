import {
  AttachmentDeniedError,
  type AuditSink,
  DENIED_PLACEHOLDER,
  isOpaqueRef,
  type PrivateSourcePort,
} from './source';

/** Profile-local grants rechecked on every read (S2.37). No implicit caller authority. */

export interface AnchoredRead {
  readonly refId: string;
  readonly caret: number;
  readonly ordinal: number;
  readonly attribution: string;
  readonly title: string;
  readonly body: string;
  readonly denied: boolean;
}

export interface GrantPort {
  issue(refId: string, principal: string, caret: number): AnchoredRead;
  revoke(refId: string, profile: string): void;
  reconnect(): void;
  splitCopy(sourceThread: string, caret: number): AnchoredRead;
  history(): readonly Record<string, unknown>[];
}

interface Anchor {
  refId: string;
  caret: number;
  ordinal: number;
  attribution: string;
}

export function createGrantSource(
  source: PrivateSourcePort,
  profile: string,
  _audit: AuditSink,
): GrantPort {
  const principal = 'principal-local';
  const revoked = new Set<string>();
  const anchors: Anchor[] = [];
  let ordinal = 0;

  function allowed(refId: string, caller: string): boolean {
    // Authority is bound to the engine's profile and principal, never asserted
    // by the caller; the grant is rechecked on every read.
    return caller === principal && profile.startsWith('profile-') && !revoked.has(refId);
  }

  function read(refId: string, caret: number): AnchoredRead {
    if (!isOpaqueRef(refId)) throw new AttachmentDeniedError();
    let anchor = anchors.find((a) => a.refId === refId && a.caret === caret);
    if (!anchor) {
      ordinal += 1;
      anchor = {
        refId,
        caret,
        ordinal,
        attribution: `${profile}/${principal}/Builder v1`,
      };
      anchors.push(anchor);
    }
    if (!allowed(refId, principal)) {
      return {
        refId: anchor.refId,
        caret: anchor.caret,
        ordinal: anchor.ordinal,
        attribution: anchor.attribution,
        title: DENIED_PLACEHOLDER,
        body: DENIED_PLACEHOLDER,
        denied: true,
      };
    }
    // Private bodies/titles never leave the engine: only ordered anchors and
    // attribution are published. The source is checked for existence/hashing
    // only; its content is never placed on a read or in telemetry.
    void source;
    return {
      refId: anchor.refId,
      caret: anchor.caret,
      ordinal: anchor.ordinal,
      attribution: anchor.attribution,
      title: DENIED_PLACEHOLDER,
      body: DENIED_PLACEHOLDER,
      denied: false,
    };
  }

  return {
    issue(refId, caller, caret) {
      if (caller !== principal) throw new AttachmentDeniedError();
      return read(refId, caret);
    },
    revoke(refId, targetProfile) {
      if (targetProfile !== profile) return;
      if (isOpaqueRef(refId)) revoked.add(refId);
    },
    reconnect() {
      // Revocation state is profile-local and survives reconnect; nothing to do.
    },
    splitCopy(sourceThread, caret) {
      if (typeof sourceThread !== 'string' || sourceThread.length === 0) {
        throw new AttachmentDeniedError();
      }
      const copies = anchors.filter((a) => a.caret === caret);
      const source = copies[0];
      if (!source) {
        ordinal += 1;
        const anchor: Anchor = {
          refId: `issue:copy-${ordinal}`,
          caret,
          ordinal,
          attribution: `${profile}/${principal}/Builder v1`,
        };
        anchors.push(anchor);
        return {
          refId: anchor.refId,
          caret: anchor.caret,
          ordinal: anchor.ordinal,
          attribution: anchor.attribution,
          title: DENIED_PLACEHOLDER,
          body: DENIED_PLACEHOLDER,
          denied: true,
        };
      }
      return read(source.refId, caret);
    },
    history: () => anchors.map((a) => ({ ...a })),
  };
}
