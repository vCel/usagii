import type { AutoVerifyConfig } from '@usagii/shared';
import { createEffect, createSignal, type JSX, on, Show, untrack } from 'solid-js';
import { Button, Input, Switch } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { SupportedLocale } from '../../i18n/types';
import type { ProjectSettingsStore } from '../../lib/project-settings';
import { NumberStepper } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { useLeaveGuard } from '../../primitives/tabs';

const MS_PER_MINUTE = 60_000;
const MAX_COMMAND_CHARS = 1024;

interface Draft {
  readonly enabled: boolean;
  readonly command: string;
  readonly maxRetries: number;
  readonly timeoutMinutes: number;
}

function toDraft(config: AutoVerifyConfig): Draft {
  return {
    enabled: config.enabled,
    command: config.command,
    maxRetries: config.maxRetries,
    timeoutMinutes: Math.min(30, Math.max(1, Math.round(config.timeoutMs / MS_PER_MINUTE))),
  };
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.enabled === b.enabled &&
    a.command === b.command &&
    a.maxRetries === b.maxRetries &&
    a.timeoutMinutes === b.timeoutMinutes
  );
}

/**
 * @primitive AutoVerifySettings (Settings › Project › Auto-Verify)
 * @invariants
 * - Feature consumer only: composes `PropertyGroup` / `PropertyRow`, `Switch`, `Input`,
 *   `NumberStepper` and `Button` — zero raw interactive tags, colors, pixel literals or chrome.
 * - Edits a local draft of the active workspace's `AutoVerifyConfig`; nothing is written until
 *   Save. An unsaved draft arms the Settings leave guard. The draft resets when the active
 *   project root (or the stored config) changes.
 * - Enabling requires a non-blank single-line command (≤ 1024 chars); self-heal attempts 0..5;
 *   timeout 1..30 minutes (stored as `timeoutMs`).
 * @consumers `AppShell` Settings registry (`project` section)
 */
export function AutoVerifySettings(props: {
  readonly store: ProjectSettingsStore;
  readonly locale?: SupportedLocale;
}): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [draft, setDraft] = createSignal<Draft>(untrack(() => toDraft(props.store.autoVerify())));
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal(false);
  const [submitted, setSubmitted] = createSignal(false);

  createEffect(
    on([() => props.store.autoVerify(), () => props.store.rootPath()], ([config]) => {
      setDraft(toDraft(config));
      setSaveError(false);
      setSubmitted(false);
    }),
  );

  const dirty = (): boolean => !sameDraft(draft(), toDraft(props.store.autoVerify()));
  useLeaveGuard(dirty);

  const commandError = (): string | undefined => {
    const d = draft();
    if (/[\r\n]/.test(d.command) || d.command.length > MAX_COMMAND_CHARS) {
      return t('settings.project.autoVerify.commandInvalid');
    }
    if (submitted() && d.enabled && d.command.trim().length === 0) {
      return t('settings.project.autoVerify.commandRequired');
    }
    return undefined;
  };

  const update = (patch: Partial<Draft>): void => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setSaveError(false);
  };

  const save = async (): Promise<void> => {
    setSubmitted(true);
    const d = draft();
    if (commandError() || (d.enabled && d.command.trim().length === 0)) return;
    setSaving(true);
    const result = await props.store.saveAutoVerify({
      enabled: d.enabled,
      command: d.command.trim(),
      maxRetries: d.maxRetries,
      timeoutMs: d.timeoutMinutes * MS_PER_MINUTE,
    });
    setSaving(false);
    setSaveError(result !== 'saved');
  };

  return (
    <Show
      when={props.store.rootPath()}
      fallback={
        <p class="m-0 text-body text-fg-muted" data-setting-id="project.autoVerify">
          {t('settings.project.noProject')}
        </p>
      }
    >
      <form
        class="flex flex-col"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <PropertyGroup label={t('settings.project.autoVerify.heading')}>
          <PropertyRow
            label={t('settings.project.autoVerify.enabled')}
            description={t('settings.project.autoVerify.enabledDesc')}
            settingId="project.autoVerify"
          >
            <Switch
              ariaLabel={t('settings.project.autoVerify.enabled')}
              checked={draft().enabled}
              disabled={!props.store.hydrated()}
              locale={props.locale}
              onChange={(enabled) => update({ enabled })}
            />
          </PropertyRow>
          <PropertyRow
            label={t('settings.project.autoVerify.command')}
            description={t('settings.project.autoVerify.commandDesc')}
            settingId="project.autoVerify.command"
            layout="stacked"
          >
            <div class="w-full font-code">
              <Input
                label={t('settings.project.autoVerify.command')}
                hideLabel
                value={draft().command}
                placeholder="bunx tsc --noEmit"
                spellcheck={false}
                autocomplete="off"
                disabled={!props.store.hydrated()}
                error={commandError()}
                locale={props.locale}
                onInput={(command) => update({ command })}
              />
            </div>
          </PropertyRow>
          <PropertyRow
            label={t('settings.project.autoVerify.maxRetries')}
            description={t('settings.project.autoVerify.maxRetriesDesc')}
            settingId="project.autoVerify.maxRetries"
          >
            <NumberStepper
              ariaLabel={t('settings.project.autoVerify.maxRetries')}
              value={draft().maxRetries}
              min={0}
              max={5}
              defaultValue={2}
              disabled={!props.store.hydrated()}
              locale={props.locale}
              onChange={(maxRetries) => update({ maxRetries })}
            />
          </PropertyRow>
          <PropertyRow
            label={t('settings.project.autoVerify.timeout')}
            settingId="project.autoVerify.timeout"
          >
            <NumberStepper
              ariaLabel={t('settings.project.autoVerify.timeout')}
              value={draft().timeoutMinutes}
              min={1}
              max={30}
              defaultValue={5}
              unit={t('settings.project.autoVerify.timeoutUnit')}
              disabled={!props.store.hydrated()}
              locale={props.locale}
              onChange={(timeoutMinutes) => update({ timeoutMinutes })}
            />
          </PropertyRow>
          <div class="flex flex-wrap items-center justify-end gap-2">
            <Show when={saveError()}>
              <span role="alert" class="text-caption text-safety-error-fg">
                {t('settings.project.autoVerify.saveFailed')}
              </span>
            </Show>
            <Show when={props.store.loadFailed()}>
              <span role="alert" class="text-caption text-safety-error-fg">
                {t('settings.project.autoVerify.loadFailed')}
              </span>
            </Show>
            <Button
              type="submit"
              variant="primary"
              loading={saving()}
              disabled={!dirty() || saving() || !props.store.hydrated()}
            >
              {t('settings.project.autoVerify.save')}
            </Button>
          </div>
        </PropertyGroup>
      </form>
    </Show>
  );
}
