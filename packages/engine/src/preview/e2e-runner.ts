import {
  type BaselineKey,
  type DeviceDescriptor,
  type E2ERunResult,
  e2eRunResultSchema,
  type TraceRetentionPolicy,
} from '@usagii/shared';
import type { ArtifactBlobPort } from './artifact-port';
import type { BaselineStore } from './baselines';
import type { PreviewAutomationPage } from './cdp-session-adapter';
import type { DevServerLeasePort } from './dev-server-port';
import type { PreviewQueueCoordinator } from './queue-coordinator';
import { isAllowedPreviewOrigin, type PreviewTargetRegistry } from './target-registry';
import type * as RedactionModule from './trace-redaction';

export type E2ERunnerErrorCode =
  | 'unknown_target'
  | 'automation_blocked'
  | 'dev_build_not_ready'
  | 'forbidden_target'
  | 'stale_navigation_generation';

export class E2ERunnerError extends Error {
  readonly code: E2ERunnerErrorCode;

  constructor(code: E2ERunnerErrorCode, message: string) {
    super(message);
    this.name = 'E2ERunnerError';
    this.code = code;
  }
}

export interface E2ERunOutcome {
  readonly result: E2ERunResult;
  readonly stageOrder: readonly string[];
  readonly navigationGeneration: number;
  readonly certificationDisclaimer: string;
}

export interface E2ERunFlowInput {
  readonly runId: string;
  readonly worktreeId: string;
  readonly targetId: string;
  readonly diffRevision: string;
  readonly expectedBuildRevision: string;
  readonly device: DeviceDescriptor;
  readonly targetUrl: string;
  readonly page: PreviewAutomationPage;
  readonly baselineKey: BaselineKey;
  readonly retentionPolicy: TraceRetentionPolicy;
  readonly actions: (page: PreviewAutomationPage) => Promise<boolean>;
  readonly extraCanaries?: readonly string[];
  readonly onStage?: (stage: string) => void;
}

/**
 * Repeatable R6 E2E flow coordinator enforcing:
 * select target -> wait for known dev build -> apply device -> navigate -> actions/assertions ->
 * capture redacted findings/screenshots/trace -> attach result to exact run & diff revision.
 */
export class E2ERunner {
  private readonly registry: PreviewTargetRegistry;
  private readonly leases: DevServerLeasePort;
  private readonly queues: PreviewQueueCoordinator;
  private readonly blobs: ArtifactBlobPort;
  private readonly baselines: BaselineStore;
  private readonly redactor: typeof RedactionModule;
  private readonly navGenerations = new Map<string, number>();

  constructor(deps: {
    registry: PreviewTargetRegistry;
    leases: DevServerLeasePort;
    queues: PreviewQueueCoordinator;
    blobs: ArtifactBlobPort;
    baselines: BaselineStore;
    redactorMod: typeof RedactionModule;
  }) {
    this.registry = deps.registry;
    this.leases = deps.leases;
    this.queues = deps.queues;
    this.blobs = deps.blobs;
    this.baselines = deps.baselines;
    this.redactor = deps.redactorMod;
  }

  private bumpGeneration(targetId: string): number {
    const next = (this.navGenerations.get(targetId) ?? 0) + 1;
    this.navGenerations.set(targetId, next);
    return next;
  }

  private assertCurrentGeneration(targetId: string, myGen: number): void {
    if (this.navGenerations.get(targetId) !== myGen) {
      throw new E2ERunnerError(
        'stale_navigation_generation',
        'navigation superseded by a newer automation run',
      );
    }
  }

  async runFlow(input: E2ERunFlowInput): Promise<E2ERunOutcome> {
    const myGen = this.bumpGeneration(input.targetId);
    const stageOrder: string[] = [];
    const markStage = (stage: string): void => {
      stageOrder.push(stage);
      input.onStage?.(stage);
    };

    const runStarted = performance.now();

    // 1. selectFlowAndTarget
    markStage('selectFlowAndTarget');
    const target = this.registry.getTarget(input.targetId);
    if (!target) {
      throw new E2ERunnerError('unknown_target', `unknown target ${input.targetId}`);
    }
    if (target.isolationVerdict !== 'proven') {
      throw new E2ERunnerError('automation_blocked', 'target isolation is blocked');
    }
    if (!isAllowedPreviewOrigin(input.targetUrl)) {
      throw new E2ERunnerError('forbidden_target', 'target URL is not allowed');
    }

    // 2. waitForKnownBuild
    markStage('waitForKnownBuild');
    const buildTimed = await this.baselines.measureStage(async () => {
      const lease = this.leases.getLease(input.worktreeId);
      if (!lease?.ready || lease.buildRevision !== input.expectedBuildRevision) {
        throw new E2ERunnerError(
          'dev_build_not_ready',
          'dev-server lease does not match expected build revision',
        );
      }
      return lease;
    });
    this.assertCurrentGeneration(input.targetId, myGen);

    // 3. applyDevice
    markStage('applyDevice');
    const emulationTimed = await this.baselines.measureStage(async () =>
      input.page.applyDevice(input.device),
    );
    this.assertCurrentGeneration(input.targetId, myGen);

    const recorder = new this.redactor.TraceRecorder({
      traceId: `trace-${input.runId}`,
      extraCanaries: input.extraCanaries,
    });
    const beforeShot = await input.page.captureScreenshot();
    const beforeDesc = await this.blobs.submit(
      {
        bytes: beforeShot.bytes,
        mediaType: 'image/png',
        width: Math.max(1, beforeShot.width),
        height: Math.max(1, beforeShot.height),
        profile: this.getProfileForRun(),
      },
      0,
    );

    // 4. navigate (runs outside `preview_user` lane; checks monotonic generation)
    markStage('navigate');
    const navTimed = await this.baselines.measureStage(async () => {
      await input.page.navigate(input.targetUrl);
    });
    this.assertCurrentGeneration(input.targetId, myGen);
    recorder.recordStep('navigate', { url: input.targetUrl, generation: myGen });

    // 5. actionsAndAssertions
    markStage('actionsAndAssertions');
    const actionsTimed = await this.baselines.measureStage(async () => {
      this.assertCurrentGeneration(input.targetId, myGen);
      return await input.actions(input.page);
    });
    this.assertCurrentGeneration(input.targetId, myGen);

    // 6. captureEvidence
    markStage('captureEvidence');
    let afterDigest = beforeDesc.digest;
    let traceDigest = beforeDesc.digest;
    let redactedConsole: ReturnType<
      typeof this.redactor.redactRecord<
        ReturnType<PreviewAutomationPage['drainFindings']>['console']
      >
    > = [];
    let redactedNetwork: ReturnType<
      typeof this.redactor.redactRecord<
        ReturnType<PreviewAutomationPage['drainFindings']>['network']
      >
    > = [];

    const captureTimed = await this.baselines.measureStage(async () => {
      const afterShot = await input.page.captureScreenshot();
      this.assertCurrentGeneration(input.targetId, myGen);
      const afterDesc = await this.blobs.submit(
        {
          bytes: afterShot.bytes,
          mediaType: 'image/png',
          width: Math.max(1, afterShot.width),
          height: Math.max(1, afterShot.height),
          profile: this.getProfileForRun(),
        },
        1,
      );
      afterDigest = afterDesc.digest;

      const rawFindings = input.page.drainFindings();
      redactedConsole = this.redactor.redactRecord(rawFindings.console, input.extraCanaries);
      redactedNetwork = this.redactor.redactRecord(rawFindings.network, input.extraCanaries);
      for (const c of redactedConsole) {
        recorder.recordConsole(c.level, c.text);
      }
      for (const n of redactedNetwork) {
        recorder.recordNetwork({ url: n.url, method: n.method, status: n.status });
      }
      recorder.recordScreenshotRef(afterDesc.digest);
      const traceEntry = recorder.finalize();
      const exportedTrace = this.redactor.exportRedactedTrace(
        traceEntry,
        input.retentionPolicy,
        input.extraCanaries,
      );
      const traceDesc = await this.blobs.submit(
        {
          bytes: new TextEncoder().encode(exportedTrace),
          mediaType: 'application/json',
          width: 1,
          height: 1,
          profile: this.getProfileForRun(),
        },
        2,
      );
      traceDigest = traceDesc.digest;
    });

    // 7. attachResult (runs on automation lane; never cross-talks with user scroll)
    markStage('attachResult');
    return await this.queues.enqueue('automation', input.targetId, async () => {
      this.assertCurrentGeneration(input.targetId, myGen);
      const timings = {
        totalMs: Math.max(0, performance.now() - runStarted),
        waitForBuildMs: buildTimed.durationMs,
        emulationMs: emulationTimed.durationMs,
        navigateMs: navTimed.durationMs,
        actionsMs: actionsTimed.durationMs,
        captureMs: captureTimed.durationMs,
      };
      const recorded = this.baselines.recordBaseline(input.baselineKey, timings);
      const result = e2eRunResultSchema.parse({
        runId: input.runId,
        targetId: input.targetId,
        certificationKind: target.certificationKind,
        diffRevision: input.diffRevision,
        buildRevision: buildTimed.value.buildRevision,
        baselineDigest: recorded.digest,
        passed: actionsTimed.value,
        beforeImageDigest: beforeDesc.digest,
        afterImageDigest: afterDigest,
        traceBlobDigest: traceDigest,
        consoleFindings: [...redactedConsole],
        networkFindings: [...redactedNetwork],
        timings,
        redacted: true,
      });
      const certificationDisclaimer =
        target.certificationKind === 'independent_chromium_fidelity'
          ? 'independent_chromium_fidelity:not_webview2_or_real_device'
          : 'isolated_webview2_brokered';
      return {
        result,
        stageOrder,
        navigationGeneration: myGen,
        certificationDisclaimer,
      };
    });
  }

  private getProfileForRun(): string {
    return this.blobs.profileId ?? this.blobs.descriptors()[0]?.profile ?? 'default';
  }
}
