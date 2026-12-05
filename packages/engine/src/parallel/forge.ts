import type {
  ForgeActionKind,
  ForgeGrant,
  ForgeProvider,
  ForgeResourceKind,
  ForgeSnapshot,
} from '@usagii/shared';

export interface ForgeActionRequest {
  readonly provider: ForgeProvider;
  readonly host: string;
  readonly ownerRepo: string;
  readonly accountAlias: string;
  readonly action: ForgeActionKind;
  readonly kind: ForgeResourceKind;
  readonly resourceNumber: number;
  readonly note?: string;
}

export interface ForgeTransportResult {
  readonly title: string;
  readonly state: string;
  readonly url: string;
}

export type ForgeTransportFn = (req: ForgeActionRequest) => Promise<ForgeTransportResult>;

function sha256Hex(raw: string): string {
  return new Bun.CryptoHasher('sha256').update(raw).digest('hex');
}

function defaultTransport(req: ForgeActionRequest): Promise<ForgeTransportResult> {
  const pathPart =
    req.kind === 'issue' ? 'issues' : req.provider === 'gitlab' ? 'merge_requests' : 'pull';
  const prefix = req.provider === 'gitlab' ? `/-/${pathPart}` : `/${pathPart}`;
  return Promise.resolve({
    title: `${req.kind.toUpperCase()} #${req.resourceNumber} (${req.ownerRepo})`,
    state: 'open',
    url: `https://${req.host}/${req.ownerRepo}${prefix}/${req.resourceNumber}`,
  });
}

/**
 * Enforces exact `(provider, host, ownerRepo, accountAlias, action)` grant scoping before any
 * GitHub/GitLab read or write action executes; denies cross-repo, cross-account, or revoked grants.
 */
export async function executeScopedForgeAction(input: {
  readonly request: ForgeActionRequest;
  readonly grants: readonly ForgeGrant[];
  readonly transport?: ForgeTransportFn;
  readonly now?: () => number;
}): Promise<{
  readonly allowed: boolean;
  readonly blocker: string | null;
  readonly snapshot: ForgeSnapshot | null;
}> {
  const req = input.request;
  const matching = input.grants.find(
    (g) =>
      g.active &&
      g.provider === req.provider &&
      g.host.toLowerCase() === req.host.toLowerCase() &&
      g.ownerRepo.toLowerCase() === req.ownerRepo.toLowerCase() &&
      g.accountAlias === req.accountAlias,
  );
  if (!matching?.allowedActions.includes(req.action)) {
    return {
      allowed: false,
      blocker: 'scope_denied',
      snapshot: null,
    };
  }

  const transport = input.transport ?? defaultTransport;
  const fetched = await transport(req);
  const ts = (input.now ?? Date.now)();
  const digest = sha256Hex(
    JSON.stringify({
      provider: req.provider,
      host: req.host,
      ownerRepo: req.ownerRepo,
      kind: req.kind,
      resourceNumber: req.resourceNumber,
      title: fetched.title,
      state: fetched.state,
      url: fetched.url,
    }),
  );

  return {
    allowed: true,
    blocker: null,
    snapshot: {
      snapshotId: `snap-${digest.slice(0, 16)}-${ts}`,
      provider: req.provider,
      host: req.host,
      ownerRepo: req.ownerRepo,
      kind: req.kind,
      resourceNumber: req.resourceNumber,
      title: fetched.title,
      state: fetched.state,
      url: fetched.url,
      accountAlias: req.accountAlias,
      digest,
      fetchedAt: ts,
    },
  };
}
