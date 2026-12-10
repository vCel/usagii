import type { JSX } from '@solidjs/web';
import type { ComputerUseCapability, McpTransport } from '@usagii/shared';
import { createSignal, For, Show } from 'solid-js';
import { Badge, Button, Input, SegmentedControl } from '../components/primitives';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import type { SupportedLocale } from '../i18n/types';
import type { ExtensibilitySession } from '../lib/extensibility-session';

export interface ExtensionsPanelProps {
  readonly session: ExtensibilitySession;
  readonly locale?: SupportedLocale;
}

const PREVIEW_DIGEST = 'a'.repeat(64);

/** Accessible M8 scoped computer use, one-use vault, minimal-env MCP, and sandboxed plugin panel. */
export function ExtensionsPanel(props: ExtensionsPanelProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);

  const [cuCapability, setCuCapability] = createSignal<ComputerUseCapability>('native_input');
  const [cuWindowId, setCuWindowId] = createSignal('win-main');

  const [vaultLabel, setVaultLabel] = createSignal('Staging Token');
  const [vaultPurpose, setVaultPurpose] = createSignal('Single-use MCP invocation');
  const [vaultConsumer, setVaultConsumer] = createSignal('mcp-local-fs');
  const [vaultEnvVar, setVaultEnvVar] = createSignal('URA_MCP_SECRET');

  const [mcpServerId, setMcpServerId] = createSignal('mcp-local-fs');
  const [mcpDisplayName, setMcpDisplayName] = createSignal('Scoped Repo FS');
  const [mcpTransport, setMcpTransport] = createSignal<McpTransport>('stdio');
  const [mcpCommandUrl, setMcpCommandUrl] = createSignal('bun run mcp-fs.ts');
  const [mcpRoot, setMcpRoot] = createSignal('C:\\repo\\app');

  const [pluginId, setPluginId] = createSignal('plug-summary');
  const [pluginName, setPluginName] = createSignal('Build Metrics');
  const [blockId, setBlockId] = createSignal('blk-metrics-1');

  const grantWindowScope = (): void => {
    void props.session.grantComputerUse({
      grantId: `grant-${cuCapability()}-${cuWindowId().trim()}`,
      principalId: 'principal-default',
      capability: cuCapability(),
      windowId: cuWindowId().trim(),
      allowedActions: ['click', 'type'],
      active: true,
    });
  };

  const previewNativeAction = (): void => {
    void props.session.previewComputerUse({
      principalId: 'principal-default',
      windowId: cuWindowId().trim(),
      foregroundWindowId: cuWindowId().trim(),
      desktopLocked: false,
      isRemoteWorker: false,
      capability: cuCapability(),
      actionKind: 'click',
      previewDigest: PREVIEW_DIGEST,
      previewCapturedAtMs: Date.now(),
      maxPreviewAgeMs: 5_000,
      execute: false,
    });
  };

  const requestVaultHandle = (): void => {
    void props.session.createVaultRequest({
      handleId: `vh-${vaultConsumer().trim()}`,
      label: vaultLabel().trim(),
      purpose: vaultPurpose().trim(),
      consumerId: vaultConsumer().trim(),
      consumerKind: 'mcp_server',
      envVarName: vaultEnvVar().trim().toUpperCase(),
      targetEnv: 'windows',
      ttlMs: 30_000,
    });
  };

  const registerMcpServer = (): void => {
    void props.session.upsertMcpServer({
      serverId: mcpServerId().trim(),
      displayName: mcpDisplayName().trim(),
      transport: mcpTransport(),
      targetEnv: 'windows',
      commandOrUrl: mcpCommandUrl().trim(),
      allowedEnvVars: ['PATH'],
      allowedRoots: [mcpRoot().trim()],
      vaultHandleId: null,
      enabled: true,
    });
  };

  const invokeMcpTool = (): void => {
    void props.session.invokeMcpTool({
      serverId: mcpServerId().trim(),
      toolName: 'inspect_workspace',
      targetPath: mcpRoot().trim(),
    });
  };

  const registerPluginBlock = (): void => {
    void props.session.registerPlugin({
      pluginId: pluginId().trim(),
      displayName: pluginName().trim(),
      version: '1.0.0',
      declarativeOnly: true,
      sandboxedHostAvailable: false,
      allowedTools: ['read_summary'],
      active: true,
      blocks: [
        {
          version: 1,
          blockId: blockId().trim(),
          trustedOrigin: 'plugin',
          kind: 'table',
          entityRef: 'workspace-main',
          expectedRevision: 1,
          displayData: { rows: 4, summary: 'Verified' },
          allowedActions: ['refresh'],
          fallbackReadOnly: false,
          fallbackText: null,
        },
      ],
    });
  };

  const runBlockAction = (targetBlockId: string, expectedRevision: number): void => {
    void props.session.runPluginBlockAction({
      pluginId: pluginId().trim(),
      blockId: targetBlockId,
      actionId: 'refresh',
      expectedRevision,
    });
  };

  return (
    <section
      aria-label={t('ext.title')}
      class="flex flex-col gap-6 p-6 bg-bg-canvas text-fg-primary font-ui"
    >
      <header class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="m-0 font-heading font-heading-accent text-heading text-fg-primary">
            {t('ext.title')}
          </h1>
          <p class="m-0 mt-1 text-caption text-fg-secondary">{t('ext.subtitle')}</p>
        </div>
        <Show when={props.session.errorCode()}>
          {(code) => (
            <Badge tone="error" locale={props.locale}>
              {t('ext.error.generic', { code: code() })}
            </Badge>
          )}
        </Show>
      </header>

      <section class="flex flex-col gap-3 p-4 rounded-panel bg-bg-surface border border-solid border-border-subtle">
        <h2 class="m-0 font-heading font-heading-accent text-body text-fg-primary">
          {t('ext.cu.heading')}
        </h2>
        <SegmentedControl
          ariaLabel={t('ext.cu.capabilityLabel')}
          locale={props.locale}
          value={cuCapability()}
          options={[
            { value: 'browser', label: t('ext.cu.cap.browser') },
            { value: 'screenshots', label: t('ext.cu.cap.screenshots') },
            { value: 'native_input', label: t('ext.cu.cap.native_input') },
          ]}
          onChange={(next) => setCuCapability(next as ComputerUseCapability)}
        />
        <Input
          label={t('ext.cu.windowLabel')}
          locale={props.locale}
          value={cuWindowId()}
          onInput={setCuWindowId}
        />
        <div class="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="primary"
            locale={props.locale}
            loading={props.session.busy()}
            onClick={grantWindowScope}
          >
            {t('ext.cu.grantAction')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            locale={props.locale}
            onClick={previewNativeAction}
          >
            {t('ext.cu.previewAction')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            locale={props.locale}
            onClick={() => void props.session.abortComputerUse('user_abort')}
          >
            {t('ext.cu.abortAction')}
          </Button>
        </div>
        <Show
          when={props.session.computerUseGrants().length > 0}
          fallback={<p class="m-0 text-caption text-fg-secondary">{t('ext.cu.grantsEmpty')}</p>}
        >
          <div class="flex flex-wrap gap-2">
            <For each={props.session.computerUseGrants()}>
              {(grant) => (
                <Badge tone={grant.active ? 'success' : 'warning'} locale={props.locale}>
                  {`${grant.capability} · ${grant.windowId}`}
                </Badge>
              )}
            </For>
          </div>
        </Show>
        <For each={props.session.computerUseLeases()}>
          {(lease) => (
            <div class="flex flex-wrap items-center justify-between gap-2 p-4 rounded-panel bg-bg-elevated border border-solid border-border-subtle">
              <span class="text-caption text-fg-primary">
                {t('ext.cu.leaseRow', {
                  capability: lease.actionKind,
                  window: lease.windowId,
                  status: lease.status,
                })}
              </span>
              <Badge
                tone={lease.status === 'aborted' || lease.status === 'denied' ? 'warning' : 'info'}
                locale={props.locale}
              >
                {lease.status}
              </Badge>
            </div>
          )}
        </For>
      </section>

      <section class="flex flex-col gap-3 p-4 rounded-panel bg-bg-surface border border-solid border-border-subtle">
        <h2 class="m-0 font-heading font-heading-accent text-body text-fg-primary">
          {t('ext.vault.heading')}
        </h2>
        <div class="flex flex-wrap gap-3">
          <div class="flex-1 min-w-0">
            <Input
              label={t('ext.vault.labelLabel')}
              locale={props.locale}
              value={vaultLabel()}
              onInput={setVaultLabel}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('ext.vault.purposeLabel')}
              locale={props.locale}
              value={vaultPurpose()}
              onInput={setVaultPurpose}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('ext.vault.consumerLabel')}
              locale={props.locale}
              value={vaultConsumer()}
              onInput={setVaultConsumer}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('ext.vault.envVarLabel')}
              locale={props.locale}
              value={vaultEnvVar()}
              onInput={setVaultEnvVar}
            />
          </div>
        </div>
        <div class="flex justify-end">
          <Button
            type="button"
            variant="primary"
            locale={props.locale}
            onClick={requestVaultHandle}
          >
            {t('ext.vault.createAction')}
          </Button>
        </div>
        <Show
          when={props.session.vaultHandles().length > 0}
          fallback={<p class="m-0 text-caption text-fg-secondary">{t('ext.vault.empty')}</p>}
        >
          <div class="flex flex-col gap-2">
            <For each={props.session.vaultHandles()}>
              {(handle) => (
                <div class="flex flex-wrap items-center justify-between gap-2 p-4 rounded-panel bg-bg-elevated border border-solid border-border-subtle">
                  <span class="text-caption text-fg-primary">
                    {t('ext.vault.row', {
                      label: handle.label,
                      envVar: handle.envVarName,
                      consumer: handle.consumerId,
                      status: handle.status,
                    })}
                  </span>
                  <Button
                    type="button"
                    variant="destructive"
                    locale={props.locale}
                    onClick={() => void props.session.revokeVaultRequest(handle.handleId)}
                  >
                    {t('ext.vault.revokeAction')}
                  </Button>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>

      <section class="flex flex-col gap-3 p-4 rounded-panel bg-bg-surface border border-solid border-border-subtle">
        <h2 class="m-0 font-heading font-heading-accent text-body text-fg-primary">
          {t('ext.mcp.heading')}
        </h2>
        <SegmentedControl
          ariaLabel={t('ext.mcp.transportLabel')}
          locale={props.locale}
          value={mcpTransport()}
          options={[
            { value: 'stdio', label: t('ext.mcp.transport.stdio') },
            { value: 'streamable_http', label: t('ext.mcp.transport.streamable_http') },
            { value: 'legacy_sse', label: t('ext.mcp.transport.legacy_sse') },
          ]}
          onChange={(next) => setMcpTransport(next as McpTransport)}
        />
        <div class="flex flex-wrap gap-3">
          <div class="flex-1 min-w-0">
            <Input
              label={t('ext.mcp.serverIdLabel')}
              locale={props.locale}
              value={mcpServerId()}
              onInput={setMcpServerId}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('ext.mcp.nameLabel')}
              locale={props.locale}
              value={mcpDisplayName()}
              onInput={setMcpDisplayName}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('ext.mcp.commandLabel')}
              locale={props.locale}
              value={mcpCommandUrl()}
              onInput={setMcpCommandUrl}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('ext.mcp.rootLabel')}
              locale={props.locale}
              value={mcpRoot()}
              onInput={setMcpRoot}
            />
          </div>
        </div>
        <div class="flex flex-wrap gap-2">
          <Button type="button" variant="primary" locale={props.locale} onClick={registerMcpServer}>
            {t('ext.mcp.upsertAction')}
          </Button>
          <Button type="button" variant="secondary" locale={props.locale} onClick={invokeMcpTool}>
            {t('ext.mcp.invokeAction')}
          </Button>
        </div>
        <Show
          when={props.session.mcpServers().length > 0}
          fallback={<p class="m-0 text-caption text-fg-secondary">{t('ext.mcp.empty')}</p>}
        >
          <div class="flex flex-wrap gap-2">
            <For each={props.session.mcpServers()}>
              {(server) => (
                <Badge tone="info" locale={props.locale}>
                  {`${server.displayName} (${server.transport})`}
                </Badge>
              )}
            </For>
          </div>
        </Show>
        <Show when={props.session.lastMcpResult()}>
          {(res) => (
            <p class="m-0 text-caption text-fg-secondary">
              {t('ext.mcp.lastResult', {
                result: res().outputSummary ?? res().blocker ?? 'denied',
                envKeys: res().envKeysPassed.join(', '),
              })}
            </p>
          )}
        </Show>
      </section>

      <section class="flex flex-col gap-3 p-4 rounded-panel bg-bg-surface border border-solid border-border-subtle">
        <h2 class="m-0 font-heading font-heading-accent text-body text-fg-primary">
          {t('ext.plugin.heading')}
        </h2>
        <div class="flex flex-wrap gap-3">
          <div class="flex-1 min-w-0">
            <Input
              label={t('ext.plugin.idLabel')}
              locale={props.locale}
              value={pluginId()}
              onInput={setPluginId}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('ext.plugin.nameLabel')}
              locale={props.locale}
              value={pluginName()}
              onInput={setPluginName}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('ext.plugin.blockIdLabel')}
              locale={props.locale}
              value={blockId()}
              onInput={setBlockId}
            />
          </div>
        </div>
        <div class="flex justify-end">
          <Button
            type="button"
            variant="primary"
            locale={props.locale}
            onClick={registerPluginBlock}
          >
            {t('ext.plugin.registerAction')}
          </Button>
        </div>
        <Show
          when={props.session.blocks().length > 0}
          fallback={<p class="m-0 text-caption text-fg-secondary">{t('ext.plugin.empty')}</p>}
        >
          <div class="flex flex-col gap-2">
            <For each={props.session.blocks()}>
              {(block) => (
                <div class="flex flex-wrap items-center justify-between gap-2 p-4 rounded-panel bg-bg-elevated border border-solid border-border-subtle">
                  <div class="flex flex-col gap-1 min-w-0">
                    <span class="text-body text-fg-primary">{`${block.blockId} (${block.kind})`}</span>
                    <Show when={block.fallbackReadOnly && block.fallbackText}>
                      {(text) => <span class="text-caption text-fg-secondary">{text()}</span>}
                    </Show>
                  </div>
                  <div class="flex items-center gap-2">
                    <Show when={block.fallbackReadOnly}>
                      <Badge tone="warning" locale={props.locale}>
                        {t('ext.plugin.fallbackBadge')}
                      </Badge>
                    </Show>
                    <Badge tone="info" locale={props.locale}>
                      {t('ext.plugin.revisionBadge', { rev: String(block.expectedRevision) })}
                    </Badge>
                    <Button
                      type="button"
                      variant="secondary"
                      locale={props.locale}
                      disabled={block.fallbackReadOnly}
                      onClick={() => runBlockAction(block.blockId, block.expectedRevision)}
                    >
                      {t('ext.plugin.actionBtn')}
                    </Button>
                  </div>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>
    </section>
  );
}
