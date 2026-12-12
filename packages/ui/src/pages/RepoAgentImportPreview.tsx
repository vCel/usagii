import type { JSX } from '@solidjs/web';
import type { RepoAgentImportCandidate, RepoAgentScanError, SubagentProfile } from '@usagii/shared';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { Badge, Checkbox, Switch } from '../components/primitives';
import { PrimitiveErrorNote } from '../components/primitives/shared';
import { translate } from '../i18n/catalog';
import type { SupportedLocale } from '../i18n/types';
import { PillButton } from '../primitives/controls/PillButton';

/** Saved-profile cap (mirrors `subagentOrchestrationSettingsSchema.profiles.max(16)`). */
const MAX_PROFILES = 16;

export interface RepoAgentImportPreviewProps {
  readonly locale: SupportedLocale;
  readonly candidates: readonly RepoAgentImportCandidate[];
  readonly errors: readonly RepoAgentScanError[];
  /** Ids already saved (to compute the 16-profile cap before sending). */
  readonly savedProfileIds: readonly string[];
  readonly includeForeign: boolean;
  /** Rescans with the foreign folders on/off. */
  readonly onIncludeForeignChange: (next: boolean) => void;
  readonly scanning?: boolean;
  /** Saves the ticked profiles (SQLite via `subagents.repoAgents.import`); resolves false on failure. */
  readonly onImport: (profiles: readonly SubagentProfile[]) => Promise<boolean>;
  readonly onCancel: () => void;
}

const SOURCE_LABEL: Record<RepoAgentImportCandidate['sourceKind'], string> = {
  usagii: '.usagii',
  claude: '.claude',
  opencode: '.opencode',
  gemini: '.gemini',
  cursor: '.cursor',
};

/**
 * Body of the **Sync Repo Agents** review-before-import dialog (mounted by `AppShell` inside
 * `<ModalHost />`, which owns the backdrop, title and close). Lists each normalized candidate with
 * its source folder, harness, workspace, a "Replaces saved" warning and collapsible normalization
 * notes, and every hook with its full shell command; unreadable files are listed separately.
 * Nothing is saved until **Import N**; the 16-role cap is checked here before sending. New,
 * command-free agents start ticked; agents that replace a saved profile or run shell commands are
 * opt-in ("Runs commands" badge). Ticks are kept by source path across rescans.
 */
export function RepoAgentImportPreview(props: RepoAgentImportPreviewProps): JSX.Element {
  const t = (
    key: Parameters<typeof translate>[1],
    params?: Parameters<typeof translate>[2],
  ): string => translate(props.locale, key, params);

  const key = (c: RepoAgentImportCandidate): string => c.sourcePath;
  /** Candidates that run shell commands from the repo (shown in full, opt-in only). */
  const commandHooks = (c: RepoAgentImportCandidate) =>
    (c.profile.hooks ?? []).filter((h) => h.command !== undefined);
  /** Default tick: new, command-free agents only; replacing or command-running ones are opt-in. */
  const defaultOn = (c: RepoAgentImportCandidate): boolean =>
    !c.replacesProfileId && commandHooks(c).length === 0;
  /** The user's explicit choices by source path; they survive rescans (foreign toggle). */
  const [touched, setTouched] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const selected = createMemo(
    (): ReadonlySet<string> =>
      new Set(props.candidates.filter((c) => touched().get(key(c)) ?? defaultOn(c)).map(key)),
  );
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<'tooMany' | 'failed' | null>(null);

  const chosen = createMemo(() => props.candidates.filter((c) => selected().has(key(c))));
  const resultingCount = createMemo(() => {
    const ids = new Set(props.savedProfileIds);
    for (const c of chosen()) ids.add(c.profile.id);
    return ids.size;
  });
  const overCap = () => resultingCount() > MAX_PROFILES;

  const toggle = (c: RepoAgentImportCandidate, on: boolean): void => {
    setFailed(null);
    setTouched((prev) => new Map(prev).set(key(c), on));
  };

  const submit = async (): Promise<void> => {
    if (overCap()) {
      setFailed('tooMany');
      return;
    }
    setBusy(true);
    try {
      const ok = await props.onImport(chosen().map((c) => c.profile));
      if (!ok) setFailed('failed');
    } finally {
      setBusy(false);
    }
  };

  const summary = (): string =>
    props.errors.length > 0
      ? t('subagents.import.summaryErrors', {
          count: String(props.candidates.length),
          errors: String(props.errors.length),
        })
      : t('subagents.import.summary', { count: String(props.candidates.length) });

  const meta = (profile: SubagentProfile): string =>
    [
      profile.harnessId,
      profile.workspaceMode === 'read_only'
        ? t('subagents.settings.workspace.readOnly')
        : profile.workspaceMode === 'worktree'
          ? t('subagents.settings.workspace.worktree')
          : t('subagents.settings.workspace.inherit'),
      ...(profile.hooks?.length
        ? [t('subagents.settings.role.hooks', { count: String(profile.hooks.length) })]
        : []),
    ].join(' · ');

  return (
    <div class="flex flex-col gap-3" data-repo-agent-import="true">
      <p class="m-0 text-caption text-fg-muted">
        {props.candidates.length === 0 && props.errors.length === 0
          ? t('subagents.import.empty')
          : summary()}
      </p>

      <ul class="m-0 flex list-none flex-col gap-1 p-0">
        <For each={props.candidates}>
          {(c) => (
            <li
              class="flex items-start gap-3 rounded-control px-2 py-2 hover:bg-element-fill-hover"
              data-repo-agent-candidate={c.sourcePath}
            >
              <div class="pt-1">
                <Checkbox
                  ariaLabel={c.profile.name}
                  checked={selected().has(key(c))}
                  disabled={busy()}
                  locale={props.locale}
                  onChange={(on) => toggle(c, on)}
                />
              </div>
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-medium text-fg-primary">{c.profile.name}</span>
                  <Badge tone={c.sourceKind === 'usagii' ? 'info' : 'neutral'}>
                    {SOURCE_LABEL[c.sourceKind]}
                  </Badge>
                  <Show when={c.replacesProfileId}>
                    <Badge tone="warning">{t('subagents.import.replaces')}</Badge>
                  </Show>
                  <Show when={commandHooks(c).length > 0}>
                    <Badge tone="warning">{t('subagents.import.runsCommands')}</Badge>
                  </Show>
                </div>
                <span class="truncate text-caption text-fg-muted">{meta(c.profile)}</span>
                <Show when={(c.profile.hooks ?? []).length > 0}>
                  <ul
                    class="m-0 flex list-none flex-col gap-1 p-0"
                    data-repo-agent-hooks={c.sourcePath}
                  >
                    <For each={c.profile.hooks ?? []}>
                      {(hook) => (
                        <li class="flex flex-col text-caption">
                          <span class="text-fg-secondary">
                            {t(`subagents.settings.hooks.event.${hook.event}` as const)} ·{' '}
                            {t(`subagents.settings.hooks.action.${hook.action}` as const)}
                            {hook.matcher ? ` · ${hook.matcher}` : ''}
                          </span>
                          <Show when={hook.command}>
                            {(command) => (
                              <code class="font-code text-code break-all text-fg-primary">
                                {command()}
                              </code>
                            )}
                          </Show>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
                <Show when={c.warnings.length > 0}>
                  <details class="text-caption">
                    <summary class="cursor-pointer text-safety-warning-fg">
                      {t('subagents.import.notes', { count: String(c.warnings.length) })}
                    </summary>
                    <ul class="m-0 mt-1 flex flex-col gap-1 pl-4 text-fg-muted">
                      <For each={c.warnings}>{(w) => <li>{w}</li>}</For>
                    </ul>
                  </details>
                </Show>
              </div>
            </li>
          )}
        </For>
        <For each={props.errors}>
          {(e) => (
            <li class="flex gap-2 px-2 py-2 text-caption text-safety-error-fg">
              <span class="font-code">{e.sourcePath}</span>
              <span>· {e.reason}</span>
            </li>
          )}
        </For>
      </ul>

      <Show when={failed()}>
        {(kind) => (
          <PrimitiveErrorNote
            message={
              kind() === 'tooMany' ? t('subagents.import.tooMany') : t('subagents.import.failed')
            }
          />
        )}
      </Show>

      <div class="flex flex-wrap items-center justify-between gap-3 pt-3">
        <Switch
          id="repo-agents-include-foreign"
          label={t('subagents.import.includeForeign')}
          checked={props.includeForeign}
          disabled={busy() || props.scanning === true}
          loading={props.scanning === true}
          locale={props.locale}
          onChange={props.onIncludeForeignChange}
        />
        <div class="flex items-center gap-2">
          <span class="text-caption text-fg-muted">
            {t('subagents.import.selected', { count: String(chosen().length) })}
          </span>
          <PillButton variant="secondary" size="sm" disabled={busy()} onClick={props.onCancel}>
            {t('subagents.import.cancel')}
          </PillButton>
          <PillButton
            variant="primary"
            size="sm"
            loading={busy()}
            disabled={chosen().length === 0 || overCap()}
            onClick={() => void submit()}
          >
            {t('subagents.import.confirm', { count: String(chosen().length) })}
          </PillButton>
        </div>
      </div>
    </div>
  );
}
