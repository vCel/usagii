import {
  BUILTIN_HARNESS_MANIFESTS,
  type CustomAcpHarness,
  customAcpHarnessSchema,
  type HarnessBlockerCode,
  type HarnessCertification,
  type HarnessManifest,
  type HarnessSessionConfigEntry,
  harnessCertificationSchema,
} from '@usagii/shared';
import { type OfficialBinaryRouteConfig, parseRouteConfig } from '../adapters/config';
import { AcpUnavailableError } from './transport/errors';

export interface LaunchResolution {
  readonly manifest: HarnessManifest;
  readonly routeConfig: OfficialBinaryRouteConfig;
  readonly binaryPath: string;
  readonly args: readonly string[];
  readonly envAllowlist: readonly string[];
  /** ACP `session/set_config_option` calls the adapter makes once the session opens (per turn). */
  readonly sessionConfig?: readonly HarnessSessionConfigEntry[];
}

export function compareSemver(a: string, b: string): number {
  const parse = (raw: string): [number, number, number] => {
    const clean = raw.replace(/^v/i, '').split(/[-+]/)[0] ?? '0.0.0';
    const [maj, min, pat] = clean.split('.').map((n) => Number.parseInt(n, 10) || 0);
    return [maj ?? 0, min ?? 0, pat ?? 0];
  };
  const [a1, a2, a3] = parse(a);
  const [b1, b2, b3] = parse(b);
  if (a1 !== b1) return a1 - b1;
  if (a2 !== b2) return a2 - b2;
  return a3 - b3;
}

/**
 * Stores versioned built-in + custom ACP harness manifests and enforces
 * fail-closed certification checks before constructing any subprocess route.
 */
export class HarnessRegistry {
  private readonly builtins = new Map<string, HarnessManifest>();
  private readonly certifications = new Map<string, HarnessCertification>();
  private readonly resolvedBinaries = new Map<string, string>();
  private readonly customs = new Map<string, CustomAcpHarness>();

  constructor(initialManifests: readonly HarnessManifest[] = BUILTIN_HARNESS_MANIFESTS) {
    for (const m of initialManifests) {
      this.builtins.set(m.harnessId, m);
      this.certifications.set(m.harnessId, m.certification);
    }
  }

  setCertification(
    harnessId: string,
    certification: HarnessCertification,
    binaryPath?: string,
  ): void {
    const parsed = harnessCertificationSchema.parse(certification);
    if (!this.builtins.has(harnessId) && !this.customs.has(harnessId)) {
      throw new AcpUnavailableError('binary_not_found');
    }
    this.certifications.set(harnessId, parsed);
    if (binaryPath !== undefined) {
      this.resolvedBinaries.set(harnessId, binaryPath);
    }
  }

  upsertCustomHarness(raw: unknown): HarnessManifest {
    const custom = customAcpHarnessSchema.parse(raw);
    this.customs.set(custom.harnessId, custom);
    if (!this.certifications.has(custom.harnessId)) {
      this.certifications.set(custom.harnessId, {
        state: 'unavailable',
        blocker: 'uncertified_build',
        verifiedVersion: null,
        capabilityTestDate: null,
      });
    }
    this.resolvedBinaries.set(custom.harnessId, custom.command);
    return this.customToManifest(custom);
  }

  list(): HarnessManifest[] {
    const out: HarnessManifest[] = [];
    for (const base of this.builtins.values()) {
      const cert = this.certifications.get(base.harnessId) ?? base.certification;
      out.push({ ...base, certification: cert });
    }
    for (const custom of this.customs.values()) {
      out.push(this.customToManifest(custom));
    }
    return out;
  }

  getManifest(harnessId: string): HarnessManifest | undefined {
    const base = this.builtins.get(harnessId);
    if (base) {
      return {
        ...base,
        certification: this.certifications.get(harnessId) ?? base.certification,
      };
    }
    const custom = this.customs.get(harnessId);
    return custom ? this.customToManifest(custom) : undefined;
  }

  resolveLaunchable(
    harnessId: string,
    rawRouteOverride?: Readonly<Record<string, unknown>>,
  ): LaunchResolution {
    const manifest = this.getManifest(harnessId);
    if (!manifest) {
      throw new AcpUnavailableError('binary_not_found');
    }
    const cert = manifest.certification;
    if (cert.state !== 'available' || cert.blocker !== null || !cert.verifiedVersion) {
      const blocker: HarnessBlockerCode = cert.blocker ?? 'uncertified_build';
      throw new AcpUnavailableError(blocker);
    }
    if (
      manifest.minimumVersion !== null &&
      compareSemver(cert.verifiedVersion, manifest.minimumVersion) < 0
    ) {
      throw new AcpUnavailableError('version_unsupported');
    }

    const binaryPath =
      this.resolvedBinaries.get(harnessId) ?? manifest.executableCandidates.win32[0] ?? harnessId;
    const candidateConfig = rawRouteOverride
      ? { ...rawRouteOverride }
      : {
          kind: 'officialBinary',
          harnessId,
          binaryPath,
          loginOwner: 'vendor-cli',
        };
    const parsed = parseRouteConfig(candidateConfig);
    if (parsed.kind !== 'officialBinary' || parsed.harnessId !== harnessId) {
      throw new AcpUnavailableError('route_undocumented');
    }

    return {
      manifest,
      routeConfig: parsed,
      binaryPath: parsed.binaryPath,
      args: manifest.acpArgs,
      envAllowlist: manifest.envAllowlist,
    };
  }

  private customToManifest(custom: CustomAcpHarness): HarnessManifest {
    const cert = this.certifications.get(custom.harnessId) ?? {
      state: 'unavailable' as const,
      blocker: 'uncertified_build' as const,
      verifiedVersion: null,
      capabilityTestDate: null,
    };
    return {
      manifestVersion: 1,
      harnessId: custom.harnessId,
      displayName: custom.displayName,
      vendorDocsUrl: 'https://agentclientprotocol.com',
      productIdentity: `Custom ACP Binary (${custom.harnessId})`,
      minimumVersion: null,
      executableCandidates: {
        win32: [custom.command],
        wsl: [custom.command],
      },
      acpArgs: custom.args,
      envAllowlist: custom.envAllowlist,
      authOwner: 'officialBinary',
      capabilities: {
        observableTurnEnd: true,
        toolIntents: true,
        enforceableReadOnly: false,
        modelSelection: false,
        systemPrefixControl: false,
        sessionLoad: false,
        images: false,
        usage: false,
        nativeApprovals: true,
      },
      certification: cert,
    };
  }
}
