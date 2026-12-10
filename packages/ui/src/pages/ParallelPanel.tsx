import type { JSX } from '@solidjs/web';
import type { ForgeActionKind, FusionConflict } from '@usagii/shared';
import { createSignal, For, Show } from 'solid-js';
import { Badge, Button, Checkbox, Input, SegmentedControl } from '../components/primitives';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import type { SupportedLocale } from '../i18n/types';
import type { ParallelSession } from '../lib/parallel-session';

export interface ParallelPanelProps {
  readonly session: ParallelSession;
  readonly locale?: SupportedLocale;
}

/** Accessible M7 6-candidate parallel worktree, walkthrough, disjoint Fusion, and scoped forge panel. */
export function ParallelPanel(props: ParallelPanelProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);

  const [repoPath, setRepoPath] = createSignal('C:\\repo\\app');
  const [baseBranch, setBaseBranch] = createSignal('main');
  const [baseOid, setBaseOid] = createSignal('abc1234');
  const [promptSummary, setPromptSummary] = createSignal('Refactor auth adapter cleanly');
  const [routesCsv, setRoutesCsv] = createSignal(
    'direct-api:openai:gpt-4.1-mini, direct-api:anthropic:claude-sonnet-4-5',
  );
  const [selectedCandidates, setSelectedCandidates] = createSignal<readonly string[]>([]);

  const [forgeProvider, setForgeProvider] = createSignal<'github' | 'gitlab'>('github');
  const [forgeHost, setForgeHost] = createSignal('github.com');
  const [forgeRepo, setForgeRepo] = createSignal('acme/usagii');
  const [forgeAlias, setForgeAlias] = createSignal('Work');
  const [forgeResourceNumber, setForgeResourceNumber] = createSignal('42');

  const parsedRoutes = (): string[] =>
    routesCsv()
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .slice(0, 6);

  const toggleCandidate = (candidateId: string, checked: boolean): void => {
    setSelectedCandidates((prev) =>
      checked
        ? prev.includes(candidateId)
          ? prev
          : [...prev, candidateId]
        : prev.filter((id) => id !== candidateId),
    );
  };

  const launchFanout = (): void => {
    const candidateRoutes = parsedRoutes();
    if (candidateRoutes.length === 0) return;
    void props.session.fanout({
      repoPath: repoPath().trim(),
      baseBranch: baseBranch().trim(),
      baseOid: baseOid().trim(),
      promptSummary: promptSummary().trim(),
      candidateRoutes,
    });
  };

  const triggerFusion = (): void => {
    const run = props.session.activeRun();
    const ids = selectedCandidates();
    if (!run || ids.length < 2) return;
    void props.session.startFusion(run.runId, ids);
  };

  const resolveAllConflicts = (fusionId: string, conflicts: readonly FusionConflict[]): void => {
    const resolutions: Record<string, 'prefer_first'> = {};
    for (const conflict of conflicts) {
      resolutions[conflict.filePath] = 'prefer_first';
    }
    void props.session.resolveFusion(fusionId, resolutions);
  };

  const currentGrantId = (): string =>
    `grant:${forgeProvider()}:${forgeHost().trim()}:${forgeRepo().trim()}:${forgeAlias().trim()}`;

  const upsertGrant = (active: boolean): void => {
    void props.session.grantForge({
      grantId: currentGrantId(),
      provider: forgeProvider(),
      host: forgeHost().trim(),
      ownerRepo: forgeRepo().trim(),
      accountAlias: forgeAlias().trim(),
      allowedActions: ['attach_read', 'comment', 'create_pr'],
      active,
    });
  };

  const invokeForgeAction = (action: ForgeActionKind): void => {
    const num = Number.parseInt(forgeResourceNumber(), 10);
    const kind = forgeProvider() === 'gitlab' ? 'mr' : 'pr';
    void props.session.runForgeAction({
      provider: forgeProvider(),
      host: forgeHost().trim(),
      ownerRepo: forgeRepo().trim(),
      accountAlias: forgeAlias().trim(),
      action,
      kind,
      resourceNumber: Number.isFinite(num) && num > 0 ? num : 1,
      note: promptSummary().trim(),
    });
  };

  return (
    <section
      aria-label={t('parallel.title')}
      class="flex flex-col gap-6 p-6 bg-bg-canvas text-fg-primary font-ui"
    >
      <header class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="m-0 font-heading font-heading-accent text-heading text-fg-primary">
            {t('parallel.title')}
          </h1>
          <p class="m-0 mt-1 text-caption text-fg-secondary">{t('parallel.subtitle')}</p>
        </div>
        <Show when={props.session.errorCode()}>
          {(code) => (
            <Badge tone="error" locale={props.locale}>
              {t('parallel.error.generic', { code: code() })}
            </Badge>
          )}
        </Show>
      </header>

      <section class="flex flex-col gap-3 p-4 rounded-panel bg-bg-surface border border-solid border-border-subtle">
        <h2 class="m-0 font-heading font-heading-accent text-body text-fg-primary">
          {t('parallel.fanout.heading')}
        </h2>
        <div class="flex flex-wrap gap-3">
          <div class="flex-1 min-w-0">
            <Input
              label={t('parallel.fanout.repoLabel')}
              locale={props.locale}
              value={repoPath()}
              onInput={setRepoPath}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('parallel.fanout.branchLabel')}
              locale={props.locale}
              value={baseBranch()}
              onInput={setBaseBranch}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('parallel.fanout.baseOidLabel')}
              locale={props.locale}
              value={baseOid()}
              onInput={setBaseOid}
            />
          </div>
        </div>
        <div class="flex flex-wrap gap-3">
          <div class="flex-1 min-w-0">
            <Input
              label={t('parallel.fanout.promptLabel')}
              locale={props.locale}
              value={promptSummary()}
              onInput={setPromptSummary}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('parallel.fanout.routesLabel')}
              locale={props.locale}
              value={routesCsv()}
              onInput={setRoutesCsv}
            />
          </div>
        </div>
        <div class="flex justify-end">
          <Button
            type="button"
            variant="primary"
            locale={props.locale}
            loading={props.session.busy()}
            onClick={launchFanout}
          >
            {t('parallel.fanout.launch')}
          </Button>
        </div>
      </section>

      <section class="flex flex-col gap-3 p-4 rounded-panel bg-bg-surface border border-solid border-border-subtle">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="m-0 font-heading font-heading-accent text-body text-fg-primary">
            {t('parallel.candidates.heading')}
          </h2>
          <Button
            type="button"
            variant="secondary"
            locale={props.locale}
            disabled={!props.session.activeRun() || selectedCandidates().length < 2}
            onClick={triggerFusion}
          >
            {t('parallel.fusion.start')}
          </Button>
        </div>
        <Show
          when={props.session.activeRun()}
          fallback={
            <p class="m-0 text-caption text-fg-secondary">{t('parallel.candidates.empty')}</p>
          }
        >
          {(run) => (
            <div class="flex flex-col gap-2">
              <For each={run().candidates}>
                {(candidate) => (
                  <div class="flex flex-wrap items-center justify-between gap-3 p-4 rounded-panel bg-bg-elevated border border-solid border-border-subtle">
                    <div class="flex flex-col gap-1 min-w-0">
                      <span class="text-body text-fg-primary">{candidate.routeId}</span>
                      <span class="text-caption text-fg-secondary">{candidate.worktreePath}</span>
                      <span class="text-caption text-fg-secondary">
                        {t('parallel.candidates.isolation', {
                          branch: candidate.branchName,
                          port: String(candidate.devServerPort),
                          terminal: candidate.terminalSlotId,
                          browser: candidate.browserTargetId,
                        })}
                      </span>
                    </div>
                    <div class="flex items-center gap-2">
                      <Badge tone="info" locale={props.locale}>
                        {candidate.status}
                      </Badge>
                      <Checkbox
                        ariaLabel={t('parallel.candidates.selectForFusion', {
                          route: candidate.routeId,
                        })}
                        checked={selectedCandidates().includes(candidate.candidateId)}
                        locale={props.locale}
                        onChange={(checked) => toggleCandidate(candidate.candidateId, checked)}
                      />
                    </div>
                  </div>
                )}
              </For>
            </div>
          )}
        </Show>
      </section>

      <section class="flex flex-col gap-3 p-4 rounded-panel bg-bg-surface border border-solid border-border-subtle">
        <h2 class="m-0 font-heading font-heading-accent text-body text-fg-primary">
          {t('parallel.walkthrough.heading')}
        </h2>
        <Show
          when={props.session.walkthroughs().length > 0}
          fallback={
            <p class="m-0 text-caption text-fg-secondary">{t('parallel.walkthrough.empty')}</p>
          }
        >
          <div class="flex flex-col gap-2">
            <For each={props.session.walkthroughs()}>
              {(item) => (
                <div class="flex flex-wrap items-center justify-between gap-2 p-4 rounded-panel bg-bg-elevated border border-solid border-border-subtle">
                  <div class="flex flex-col gap-1 min-w-0">
                    <span class="text-body text-fg-primary">{item.title}</span>
                    <span class="text-caption text-fg-secondary">
                      {item.filePath} · {item.hunkId}
                    </span>
                  </div>
                  <Badge tone={item.stale ? 'warning' : 'success'} locale={props.locale}>
                    {item.stale
                      ? t('parallel.walkthrough.stale', { hash: item.patchHash })
                      : t('parallel.walkthrough.fresh', { hash: item.patchHash })}
                  </Badge>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>

      <section class="flex flex-col gap-3 p-4 rounded-panel bg-bg-surface border border-solid border-border-subtle">
        <h2 class="m-0 font-heading font-heading-accent text-body text-fg-primary">
          {t('parallel.fusion.heading')}
        </h2>
        <Show
          when={props.session.fusions().length > 0}
          fallback={<p class="m-0 text-caption text-fg-secondary">{t('parallel.fusion.empty')}</p>}
        >
          <div class="flex flex-col gap-2">
            <For each={props.session.fusions()}>
              {(session) => (
                <div class="flex flex-wrap items-center justify-between gap-3 p-4 rounded-panel bg-bg-elevated border border-solid border-border-subtle">
                  <div class="flex flex-col gap-1 min-w-0">
                    <span class="text-body text-fg-primary">
                      {t('parallel.fusion.branch', {
                        branch: session.fusionBranch,
                        status: session.status,
                      })}
                    </span>
                    <span class="text-caption text-fg-secondary">{session.fusionWorktreePath}</span>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    locale={props.locale}
                    onClick={() => resolveAllConflicts(session.fusionId, session.conflicts)}
                  >
                    {t('parallel.fusion.resolveChecks')}
                  </Button>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>

      <section class="flex flex-col gap-3 p-4 rounded-panel bg-bg-surface border border-solid border-border-subtle">
        <h2 class="m-0 font-heading font-heading-accent text-body text-fg-primary">
          {t('parallel.forge.heading')}
        </h2>
        <SegmentedControl
          ariaLabel={t('parallel.forge.providerLabel')}
          locale={props.locale}
          value={forgeProvider()}
          options={[
            { value: 'github', label: t('parallel.forge.provider.github') },
            { value: 'gitlab', label: t('parallel.forge.provider.gitlab') },
          ]}
          onChange={(next) => {
            const p = next as 'github' | 'gitlab';
            setForgeProvider(p);
            setForgeHost(p === 'gitlab' ? 'gitlab.com' : 'github.com');
          }}
        />
        <div class="flex flex-wrap gap-3">
          <div class="flex-1 min-w-0">
            <Input
              label={t('parallel.forge.hostLabel')}
              locale={props.locale}
              value={forgeHost()}
              onInput={setForgeHost}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('parallel.forge.repoLabel')}
              locale={props.locale}
              value={forgeRepo()}
              onInput={setForgeRepo}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('parallel.forge.aliasLabel')}
              locale={props.locale}
              value={forgeAlias()}
              onInput={setForgeAlias}
            />
          </div>
          <div class="flex-1 min-w-0">
            <Input
              label={t('parallel.forge.resourceLabel')}
              locale={props.locale}
              value={forgeResourceNumber()}
              onInput={setForgeResourceNumber}
            />
          </div>
        </div>
        <div class="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            locale={props.locale}
            onClick={() => upsertGrant(true)}
          >
            {t('parallel.forge.grantAction')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            locale={props.locale}
            onClick={() => upsertGrant(false)}
          >
            {t('parallel.forge.revokeAction')}
          </Button>
          <Button
            type="button"
            variant="primary"
            locale={props.locale}
            onClick={() => invokeForgeAction('attach_read')}
          >
            {t('parallel.forge.attachAction')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            locale={props.locale}
            onClick={() => invokeForgeAction('comment')}
          >
            {t('parallel.forge.commentAction')}
          </Button>
        </div>

        <Show
          when={props.session.grants().length > 0}
          fallback={
            <p class="m-0 text-caption text-fg-secondary">{t('parallel.forge.grantsEmpty')}</p>
          }
        >
          <div class="flex flex-wrap gap-2">
            <For each={props.session.grants()}>
              {(grant) => (
                <Badge tone={grant.active ? 'success' : 'warning'} locale={props.locale}>
                  {`${grant.provider}:${grant.host}/${grant.ownerRepo} (${grant.accountAlias})`}
                </Badge>
              )}
            </For>
          </div>
        </Show>

        <Show when={props.session.snapshots().length > 0}>
          <div class="flex flex-col gap-2">
            <h3 class="m-0 font-heading font-heading-accent text-caption text-fg-secondary">
              {t('parallel.forge.snapshotsHeading')}
            </h3>
            <For each={props.session.snapshots()}>
              {(snap) => (
                <div class="flex flex-wrap items-center justify-between gap-2 p-4 rounded-panel bg-bg-elevated border border-solid border-border-subtle">
                  <span class="text-caption text-fg-primary">
                    {`${snap.provider}:${snap.ownerRepo}#${String(snap.resourceNumber)} · ${snap.title} (${snap.state})`}
                  </span>
                  <span class="text-caption text-fg-secondary">{snap.digest}</span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>
    </section>
  );
}
