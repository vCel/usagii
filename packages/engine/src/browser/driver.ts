import {
  type BrowserAutomationDriverKind,
  type BrowserRouteMockSpec,
  type BrowserTestSuiteRequest,
  type BrowserTestSuiteResult,
  browserRouteMockSpecSchema,
  browserTestSuiteRequestSchema,
  browserTestSuiteResultSchema,
} from '@usagii/shared';
import {
  isAllowedPreviewOrigin,
  PreviewRegistryError,
  type PreviewTargetRegistry,
} from '../preview/target-registry';
import { assertIsolatedPreviewCdpPort } from './cdp-client';

/**
 * @primitive BrowserAutomationDriver & AgentBrowserDriver
 * @invariants
 * - Typed strictly against `@usagii/shared` schemas with zero `playwright-core` type or runtime imports leaked into core modules.
 * - `AgentBrowserDriver` is the default interactive AI agent driver routing commands via `agent-browser --cdp <port> --pin-tab` after R10 port/origin validation and `--` positional separation.
 * @consumers Agent turns (`agent-browser`), `PlaywrightCdpDriver`, `ToolManager` schema gating
 */

export interface DriverConnectOptions {
  readonly registry?: PreviewTargetRegistry;
  readonly targetId?: string;
  readonly ownerId?: string;
}

export interface BrowserAutomationDriver {
  readonly kind: BrowserAutomationDriverKind;
  connect(cdpPort: number, options?: DriverConnectOptions): Promise<void>;
  runTestSuite(request: BrowserTestSuiteRequest): Promise<BrowserTestSuiteResult>;
  mockRoute(spec: BrowserRouteMockSpec): Promise<() => Promise<void>>;
  dispose(): Promise<void>;
}

export interface AgentBrowserCommandOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface AgentBrowserDriverOptions {
  readonly binaryPath?: string;
  readonly defaultTimeoutMs?: number;
  readonly runCommand?: (
    cmd: readonly string[],
    options?: { timeoutMs?: number },
  ) => Promise<AgentBrowserCommandOutput>;
}

const DEFAULT_AGENT_BROWSER_TIMEOUT_MS = 30_000;
const MAX_CLI_INLINE_BODY_BYTES = 16_384;

/** Builds `agent-browser` CLI arguments always pinned to the isolated CDP tab. */
export function buildAgentBrowserArgs(cdpPort: number, commandArgs: readonly string[]): string[] {
  assertIsolatedPreviewCdpPort(cdpPort);
  return ['--cdp', String(cdpPort), '--pin-tab', ...commandArgs];
}

async function defaultRunCommand(
  cmd: readonly string[],
  options?: { timeoutMs?: number },
): Promise<AgentBrowserCommandOutput> {
  const proc = Bun.spawn([...cmd], { stdout: 'pipe', stderr: 'pipe' });
  // Drain streams concurrently with process exit so large output cannot deadlock the 64 KB pipe buffer.
  const stdoutPromise = new Response(proc.stdout).text();
  const stderrPromise = new Response(proc.stderr).text();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_AGENT_BROWSER_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
      reject(new Error(`agent-browser timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    const [exitCode, stdout, stderr] = await Promise.race([
      Promise.all([proc.exited, stdoutPromise, stderrPromise]),
      timeoutPromise,
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    if (timer) clearTimeout(timer);
    if (!timedOut) {
      await Promise.allSettled([stdoutPromise, stderrPromise]);
    }
  }
}

/** Primary AI agent browser driver routing interactive steps via `agent-browser --cdp <port> --pin-tab`. */
export class AgentBrowserDriver implements BrowserAutomationDriver {
  readonly kind: BrowserAutomationDriverKind = 'agent-browser';
  private readonly binaryPath: string;
  private readonly defaultTimeoutMs: number;
  private readonly runCommand: NonNullable<AgentBrowserDriverOptions['runCommand']>;
  private cdpPort: number | null = null;
  private readonly activeMockRoutes = new Set<string>();
  private attachedRegistry: {
    registry: PreviewTargetRegistry;
    targetId: string;
    ownerId: string;
  } | null = null;

  constructor(options: AgentBrowserDriverOptions = {}) {
    const requested = options.binaryPath ?? 'agent-browser';
    this.binaryPath = options.binaryPath ? requested : (Bun.which(requested) ?? requested);
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_AGENT_BROWSER_TIMEOUT_MS;
    this.runCommand = options.runCommand ?? defaultRunCommand;
  }

  async connect(cdpPort: number, options?: DriverConnectOptions): Promise<void> {
    assertIsolatedPreviewCdpPort(cdpPort);
    if (this.attachedRegistry) {
      await this.dispose();
    }
    if (options?.registry && options.targetId) {
      const target = options.registry.getTarget(options.targetId);
      if (target?.isolationVerdict !== 'proven') {
        throw new PreviewRegistryError(
          'automation_blocked',
          'preview target isolation is blocked or unknown',
        );
      }
      if (!isAllowedPreviewOrigin(target.url)) {
        throw new PreviewRegistryError(
          'forbidden_target',
          `refusing trusted-shell target: ${target.url}`,
        );
      }
      const ownerId = options.ownerId ?? 'agent-browser';
      options.registry.attachExclusive(options.targetId, ownerId);
      this.attachedRegistry = { registry: options.registry, targetId: options.targetId, ownerId };
    }
    this.cdpPort = cdpPort;
  }

  async runAction(
    commandArgs: readonly string[],
    timeoutMs?: number,
  ): Promise<AgentBrowserCommandOutput> {
    if (this.cdpPort === null) {
      throw new Error('AgentBrowserDriver is not connected');
    }
    const args = buildAgentBrowserArgs(this.cdpPort, commandArgs);
    return this.runCommand([this.binaryPath, ...args], {
      timeoutMs: timeoutMs ?? this.defaultTimeoutMs,
    });
  }

  async runTestSuite(request: BrowserTestSuiteRequest): Promise<BrowserTestSuiteResult> {
    const parsed = browserTestSuiteRequestSchema.parse(request);
    if (parsed.targetUrl && !isAllowedPreviewOrigin(parsed.targetUrl)) {
      throw new PreviewRegistryError(
        'forbidden_target',
        `forbidden preview targetUrl: ${parsed.targetUrl}`,
      );
    }
    if (this.cdpPort === null) {
      throw new Error('AgentBrowserDriver is not connected');
    }
    const started = performance.now();
    const args = ['test'];
    if (parsed.targetUrl) args.push('--url', parsed.targetUrl);
    if (parsed.grep) args.push('--grep', parsed.grep);
    args.push('--', parsed.suitePath);
    const out = await this.runAction(args, parsed.timeoutMs);
    const passed = out.exitCode === 0;
    return browserTestSuiteResultSchema.parse({
      passed,
      total: 1,
      passedCount: passed ? 1 : 0,
      failedCount: passed ? 0 : 1,
      durationMs: Math.max(0, performance.now() - started),
      driver: this.kind,
      output: (out.stdout || out.stderr).slice(0, 65_536),
    });
  }

  async mockRoute(spec: BrowserRouteMockSpec): Promise<() => Promise<void>> {
    const parsed = browserRouteMockSpecSchema.parse(spec);
    if (this.cdpPort === null) {
      throw new Error('AgentBrowserDriver is not connected');
    }
    if (Buffer.byteLength(parsed.body, 'utf8') > MAX_CLI_INLINE_BODY_BYTES) {
      throw new Error(
        `AgentBrowserDriver mockRoute body exceeds ${MAX_CLI_INLINE_BODY_BYTES} bytes Windows CLI limit; use PlaywrightCdpDriver for large route payloads`,
      );
    }
    this.activeMockRoutes.add(parsed.urlPattern);
    await this.runAction(
      ['route', '--status', String(parsed.status), '--body', parsed.body, '--', parsed.urlPattern],
      this.defaultTimeoutMs,
    );
    let cleaned = false;
    return async () => {
      if (cleaned) return;
      cleaned = true;
      this.activeMockRoutes.delete(parsed.urlPattern);
      if (this.cdpPort !== null) {
        await this.runAction(['unroute', '--', parsed.urlPattern], this.defaultTimeoutMs).catch(
          () => undefined,
        );
      }
    };
  }

  async dispose(): Promise<void> {
    if (this.cdpPort !== null && this.activeMockRoutes.size > 0) {
      const patterns = Array.from(this.activeMockRoutes);
      this.activeMockRoutes.clear();
      for (const pattern of patterns) {
        await this.runAction(['unroute', '--', pattern], this.defaultTimeoutMs).catch(
          () => undefined,
        );
      }
    } else {
      this.activeMockRoutes.clear();
    }
    this.cdpPort = null;
    if (this.attachedRegistry) {
      const { registry, targetId, ownerId } = this.attachedRegistry;
      this.attachedRegistry = null;
      try {
        registry.detach(targetId, ownerId);
      } catch {
        // Ignore if already unregistered.
      }
    }
  }
}
