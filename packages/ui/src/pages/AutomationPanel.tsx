import type { JSX } from '@solidjs/web';
import type { BridgePlatform, PairedClientMode } from '@usagii/shared';
import { createSignal, For, Show } from 'solid-js';
import { Badge, Button, Input, SegmentedControl } from '../components/primitives';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import type { SupportedLocale } from '../i18n/types';
import type { AutomationSession } from '../lib/automation-session';

export interface AutomationPanelProps {
  readonly session: AutomationSession;
  readonly locale?: SupportedLocale;
}

const PATCH_DIGEST = 'b'.repeat(64);
const MANIFEST_DIGEST = 'c'.repeat(64);
const RELAY_FINGERPRINT = 'a'.repeat(64);

/** Accessible M9 panel for paired clients, remote worker leases, DAG workflows, DST schedules & bot bridges. */
export function AutomationPanel(props: AutomationPanelProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);

  const [deviceId, setDeviceId] = createSignal('client-pixel-9');
  const [deviceName, setDeviceName] = createSignal('Pixel 9 Pro');
  const [pairMode, setPairMode] = createSignal<PairedClientMode>('read_only_mirror');
  const [pairCode, setPairCode] = createSignal('PAIR-9942');

  const [leaseId, setLeaseId] = createSignal('lease-remote-1');
  const [workerId, setWorkerId] = createSignal('worker-cloud-eu');

  const [workflowId, setWorkflowId] = createSignal('wf-nightly-audit');
  const [scheduleId, setScheduleId] = createSignal('sched-nightly-audit');
  const [timezone, setTimezone] = createSignal('Australia/Sydney');

  const [bridgePlatform, setBridgePlatform] = createSignal<BridgePlatform>('slack');
  const [bridgeExternalUser, setBridgeExternalUser] = createSignal('U-OPS-01');
  const [bridgeCommand, setBridgeCommand] = createSignal('run:audit');

  const handlePairClient = (): void => {
    void props.session.pairClient({
      clientId: deviceId().trim(),
      deviceName: deviceName().trim(),
      platform: 'mobile',
      mode: pairMode(),
      pairingCode: pairCode().trim(),
      confirmLocal: true,
      relayKeyFingerprint: RELAY_FINGERPRINT,
      allowedScopes:
        pairMode() === 'authorized_control' ? ['thread.read', 'workflow.run'] : ['thread.read'],
    });
  };

  const handleCreateLease = (): void => {
    void props.session.createWorkerLease({
      leaseId: leaseId().trim(),
      workerId: workerId().trim(),
      jobId: 'job-audit-42',
      epoch: 1,
      baseOid: '0123456789abcdef',
      patchDigest: PATCH_DIGEST,
      artifactManifestDigest: MANIFEST_DIGEST,
      localAuthForwarded: false,
      ttlMs: 300_000,
    });
  };

  const handleReconcileLease = (): void => {
    void props.session.reconcileWorkerLease({
      leaseId: leaseId().trim(),
      epoch: 1,
      patchDigest: PATCH_DIGEST,
      artifactManifestDigest: MANIFEST_DIGEST,
      diffPreview: 'src/audit.ts (+12/-2)',
    });
  };

  const handleUpsertWorkflow = (): void => {
    void props.session.upsertWorkflow({
      workflowId: workflowId().trim(),
      version: 1,
      displayName: 'Nightly Regression Audit',
      concurrencyLimit: 2,
      steps: [
        {
          stepId: 'lint',
          dependsOn: [],
          action: 'biome ci',
          requiredGrant: 'repo.read',
          retryBudget: 1,
        },
        {
          stepId: 'test',
          dependsOn: ['lint'],
          action: 'bun test',
          requiredGrant: 'repo.read',
          retryBudget: 1,
        },
      ],
      active: true,
    });
  };

  const handleStartWorkflowRun = (): void => {
    void props.session.startWorkflowRun({
      runId: `run-${Date.now()}`,
      workflowId: workflowId().trim(),
      idempotencyKey: 'manual-check-1',
      grantedScopes: ['repo.read'],
    });
  };

  const handleUpsertSchedule = (): void => {
    void props.session.upsertSchedule({
      scheduleId: scheduleId().trim(),
      workflowId: workflowId().trim(),
      kind: 'interval',
      expression: 'every 15m',
      timezone: timezone().trim(),
      dstPolicy: 'run_once_later',
      nextDueAt: 1_000,
      active: true,
    });
  };

  const handleSimulateWake = (): void => {
    void props.session.evaluateSchedules({
      nowMs: 3_600_000,
      graceWindowMs: 60_000,
    });
  };

  const handleUpsertBridge = (): void => {
    void props.session.upsertBridgeBinding({
      bindingId: `bind-${bridgePlatform()}`,
      platform: bridgePlatform(),
      externalUserId: bridgeExternalUser().trim(),
      channelId: 'chan-ops',
      principalId: 'principal-ops',
      projectId: 'proj-main',
      allowedCommands: ['run:audit'],
      verified: true,
      active: true,
    });
  };

  const handleDispatchBridge = (): void => {
    void props.session.dispatchBridgeCommand({
      eventId: `ev-${Date.now()}`,
      bindingId: `bind-${bridgePlatform()}`,
      command: bridgeCommand().trim(),
      rawPayloadText: 'Trigger nightly audit bearer Bearer secret123',
    });
  };

  return (
    <section
      aria-label={t('auto.title')}
      class="w-full p-4 flex flex-col gap-4 bg-bg-canvas text-fg-primary font-ui"
    >
      <header class="flex flex-col gap-1">
        <h2 class="m-0 font-ui font-heading text-heading text-fg-primary">{t('auto.title')}</h2>
        <p class="m-0 text-body text-fg-secondary">{t('auto.subtitle')}</p>
      </header>

      <Show when={props.session.errorCode()}>
        {(code) => (
          <div
            role="alert"
            class="rounded-panel border border-solid border-safety-error-border bg-safety-error-bg p-3 text-caption text-safety-error-fg"
          >
            {t('auto.error.generic', { code: code() })}
          </div>
        )}
      </Show>

      <div class="rounded-panel border border-solid border-border-subtle bg-bg-elevated p-3 flex flex-col gap-3">
        <span class="text-body font-heading text-fg-primary">{t('auto.pairing.heading')}</span>
        <Input
          id="auto-client-id"
          label={t('auto.pairing.clientIdLabel')}
          value={deviceId()}
          onInput={setDeviceId}
        />
        <Input
          id="auto-client-name"
          label={t('auto.pairing.deviceNameLabel')}
          value={deviceName()}
          onInput={setDeviceName}
        />
        <Input
          id="auto-pair-code"
          label={t('auto.pairing.codeLabel')}
          value={pairCode()}
          onInput={setPairCode}
        />
        <SegmentedControl<PairedClientMode>
          ariaLabel={t('auto.pairing.modeLabel')}
          value={pairMode()}
          onChange={setPairMode}
          options={[
            { value: 'read_only_mirror', label: t('auto.pairing.mode.mirror') },
            { value: 'authorized_control', label: t('auto.pairing.mode.control') },
          ]}
        />
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={handlePairClient}>
            {t('auto.pairing.pairAction')}
          </Button>
          <Button
            variant="secondary"
            onClick={() => void props.session.revokeClient(deviceId().trim())}
          >
            {t('auto.pairing.revokeAction')}
          </Button>
        </div>
        <Show
          when={props.session.pairedClients().length > 0}
          fallback={<p class="m-0 text-caption text-fg-muted">{t('auto.pairing.empty')}</p>}
        >
          <For each={props.session.pairedClients()}>
            {(client) => (
              <div class="rounded-control border border-solid border-border-subtle bg-bg-surface p-2 flex items-center justify-between gap-2 text-caption">
                <span class="text-fg-primary">
                  {client.deviceName} · {client.mode}
                </span>
                <Badge tone={client.active ? 'success' : 'warning'}>
                  {client.active ? t('auto.status.active') : t('auto.status.revoked')}
                </Badge>
              </div>
            )}
          </For>
        </Show>
      </div>

      <div class="rounded-panel border border-solid border-border-subtle bg-bg-elevated p-3 flex flex-col gap-3">
        <span class="text-body font-heading text-fg-primary">{t('auto.workers.heading')}</span>
        <Input
          id="auto-lease-id"
          label={t('auto.workers.leaseLabel')}
          value={leaseId()}
          onInput={setLeaseId}
        />
        <Input
          id="auto-worker-id"
          label={t('auto.workers.workerLabel')}
          value={workerId()}
          onInput={setWorkerId}
        />
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={handleCreateLease}>
            {t('auto.workers.createAction')}
          </Button>
          <Button variant="secondary" onClick={handleReconcileLease}>
            {t('auto.workers.reconcileAction')}
          </Button>
        </div>
        <Show
          when={props.session.workerLeases().length > 0}
          fallback={<p class="m-0 text-caption text-fg-muted">{t('auto.workers.empty')}</p>}
        >
          <For each={props.session.workerLeases()}>
            {(lease) => (
              <div class="rounded-control border border-solid border-border-subtle bg-bg-surface p-2 text-caption text-fg-secondary">
                {t('auto.workers.row', {
                  worker: lease.workerId,
                  status: lease.status,
                  epoch: String(lease.epoch),
                })}
              </div>
            )}
          </For>
        </Show>
      </div>

      <div class="rounded-panel border border-solid border-border-subtle bg-bg-elevated p-3 flex flex-col gap-3">
        <span class="text-body font-heading text-fg-primary">{t('auto.workflows.heading')}</span>
        <Input
          id="auto-workflow-id"
          label={t('auto.workflows.idLabel')}
          value={workflowId()}
          onInput={setWorkflowId}
        />
        <Input
          id="auto-schedule-id"
          label={t('auto.workflows.scheduleLabel')}
          value={scheduleId()}
          onInput={setScheduleId}
        />
        <Input
          id="auto-timezone"
          label={t('auto.workflows.tzLabel')}
          value={timezone()}
          onInput={setTimezone}
        />
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={handleUpsertWorkflow}>
            {t('auto.workflows.registerAction')}
          </Button>
          <Button variant="primary" onClick={handleStartWorkflowRun}>
            {t('auto.workflows.runAction')}
          </Button>
          <Button variant="secondary" onClick={handleUpsertSchedule}>
            {t('auto.workflows.scheduleAction')}
          </Button>
          <Button variant="secondary" onClick={handleSimulateWake}>
            {t('auto.workflows.evaluateAction')}
          </Button>
        </div>
        <Show when={props.session.occurrences().length > 0}>
          <For each={props.session.occurrences()}>
            {(occ) => (
              <div class="rounded-control border border-solid border-border-subtle bg-bg-surface p-2 text-caption text-fg-secondary">
                {occ.scheduleId} · {occ.occurrenceKey} · {occ.status}
              </div>
            )}
          </For>
        </Show>
      </div>

      <div class="rounded-panel border border-solid border-border-subtle bg-bg-elevated p-3 flex flex-col gap-3">
        <span class="text-body font-heading text-fg-primary">{t('auto.bridges.heading')}</span>
        <SegmentedControl<BridgePlatform>
          ariaLabel={t('auto.bridges.platformLabel')}
          value={bridgePlatform()}
          onChange={setBridgePlatform}
          options={[
            { value: 'slack', label: t('auto.bridges.platform.slack') },
            { value: 'discord', label: t('auto.bridges.platform.discord') },
            { value: 'telegram', label: t('auto.bridges.platform.telegram') },
          ]}
        />
        <Input
          id="auto-bridge-user"
          label={t('auto.bridges.userLabel')}
          value={bridgeExternalUser()}
          onInput={setBridgeExternalUser}
        />
        <Input
          id="auto-bridge-cmd"
          label={t('auto.bridges.commandLabel')}
          value={bridgeCommand()}
          onInput={setBridgeCommand}
        />
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={handleUpsertBridge}>
            {t('auto.bridges.bindAction')}
          </Button>
          <Button variant="secondary" onClick={handleDispatchBridge}>
            {t('auto.bridges.dispatchAction')}
          </Button>
        </div>
        <Show
          when={props.session.bridgeEvents().length > 0}
          fallback={<p class="m-0 text-caption text-fg-muted">{t('auto.bridges.empty')}</p>}
        >
          <For each={props.session.bridgeEvents()}>
            {(ev) => (
              <div class="rounded-control border border-solid border-border-subtle bg-bg-surface p-2 text-caption text-fg-secondary">
                {ev.notificationSummary}
              </div>
            )}
          </For>
        </Show>
      </div>
    </section>
  );
}
