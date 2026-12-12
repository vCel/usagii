import type { JSX } from '@solidjs/web';
import type { OptionalToolSpec, OptionalToolStatus } from '@usagii/shared';
import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { Button, Input, Switch } from '../components/primitives';
import { translate } from '../i18n/catalog';
import type { SupportedLocale } from '../i18n/types';
import type { createBrowserSettings } from '../lib/browser-settings';
import { cn } from '../lib/cn';
import type { OptionalToolsSessionIpc } from '../lib/engine-ipc';
import { PropertyGroup, PropertyRow } from '../primitives/form';
import { useLeaveGuard } from '../primitives/tabs';

function sanitizeToolError(raw: string | undefined, fallback: string): string | undefined {
  if (!raw) return undefined;
  // Never surface raw local filesystem paths or stack traces in Settings UI.
  if (/[A-Za-z]:\\|\/(?:Users|home|var|tmp|AppData)\//i.test(raw)) {
    return fallback;
  }
  return raw;
}

export function BrowserSettingsPanel(props: {
  readonly settings: ReturnType<typeof createBrowserSettings>;
  readonly locale: SupportedLocale;
  readonly optionalTools?: Pick<
    OptionalToolsSessionIpc,
    'probeOptionalTool' | 'installOptionalTool'
  >;
}): JSX.Element {
  const [draft, setDraft] = createSignal(props.settings.homepage());
  const [error, setError] = createSignal<'invalid' | 'save_failed'>();
  const [playwrightSpec, setPlaywrightSpec] = createSignal<OptionalToolSpec | null>(null);
  const [probing, setProbing] = createSignal(false);
  const [installing, setInstalling] = createSignal(false);
  const [toolError, setToolError] = createSignal<string | undefined>(undefined);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  const t = (key: Parameters<typeof translate>[1]): string => translate(props.locale, key);
  // An edited, unsaved homepage (including one whose save failed) asks before Settings navigates away.
  useLeaveGuard(() => draft() !== props.settings.homepage());

  const probePlaywright = async (): Promise<void> => {
    if (!props.optionalTools || probing()) return;
    setProbing(true);
    setToolError(undefined);
    try {
      const spec = await props.optionalTools.probeOptionalTool('playwright-core');
      if (disposed) return;
      setPlaywrightSpec(spec);
      setToolError(
        sanitizeToolError(spec.errorMessage, t('browser.settings.playwrightStatusError')),
      );
    } catch (err) {
      if (disposed) return;
      const msg = err instanceof Error ? err.message : String(err);
      setToolError(sanitizeToolError(msg, t('browser.settings.playwrightStatusError')));
    } finally {
      if (!disposed) {
        setProbing(false);
      }
    }
  };

  const installPlaywright = async (): Promise<void> => {
    if (!props.optionalTools || installing()) return;
    setInstalling(true);
    setToolError(undefined);
    try {
      const spec = await props.optionalTools.installOptionalTool('playwright-core');
      if (disposed) return;
      setPlaywrightSpec(spec);
      setToolError(
        sanitizeToolError(spec.errorMessage, t('browser.settings.playwrightStatusError')),
      );
    } catch (err) {
      if (disposed) return;
      const msg = err instanceof Error ? err.message : String(err);
      setToolError(sanitizeToolError(msg, t('browser.settings.playwrightStatusError')));
    } finally {
      if (!disposed) {
        setInstalling(false);
      }
    }
  };

  createEffect(
    () => undefined,
    () => {
      void probePlaywright();
    },
  );

  const effectiveToolStatus = (): OptionalToolStatus => {
    if (installing()) return 'installing';
    return playwrightSpec()?.status ?? 'not_installed';
  };

  const statusLabel = (): string => {
    if (probing() && !installing()) return t('browser.settings.playwrightChecking');
    switch (effectiveToolStatus()) {
      case 'ready':
        return t('browser.settings.playwrightStatusReady');
      case 'installing':
        return t('browser.settings.playwrightStatusInstalling');
      case 'error':
        return t('browser.settings.playwrightStatusError');
      default:
        return t('browser.settings.playwrightStatusNotInstalled');
    }
  };

  const displayedToolError = (): string | undefined => toolError();

  return (
    <div class="flex flex-col gap-5">
      <form
        class="flex flex-col"
        novalidate
        onSubmit={(event) => {
          event.preventDefault();
          const result = props.settings.saveHomepage(draft());
          if (result === 'saved') {
            setError(undefined);
            setDraft(props.settings.homepage());
          } else {
            setError(result);
          }
        }}
      >
        <PropertyGroup label={t('browser.settings.general')}>
          <PropertyRow
            label={t('browser.settings.homepage')}
            settingId="browser.homepage"
            layout="stacked"
          >
            <div class="flex w-full flex-wrap items-start gap-2">
              <div class="min-w-0 flex-1">
                <Input
                  label={t('browser.settings.homepage')}
                  hideLabel
                  value={draft()}
                  type="url"
                  spellcheck={false}
                  error={
                    error() === 'invalid'
                      ? t('browser.settings.invalidHomepage')
                      : error() === 'save_failed'
                        ? t('browser.settings.saveFailed')
                        : undefined
                  }
                  onInput={(value) => {
                    setDraft(value);
                    setError(undefined);
                  }}
                />
              </div>
              <Button
                type="submit"
                variant="primary"
                disabled={draft() === props.settings.homepage()}
              >
                {t('browser.settings.save')}
              </Button>
            </div>
          </PropertyRow>
        </PropertyGroup>
      </form>

      <PropertyGroup label={t('browser.settings.automation')}>
        <PropertyRow
          label={t('browser.settings.playwrightTitle')}
          description={t('browser.settings.playwrightDesc')}
          settingId="browser.playwright"
          layout="stacked"
        >
          <div class="flex w-full flex-col gap-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span
                role="status"
                aria-live={probing() && !installing() ? 'off' : 'polite'}
                data-playwright-status={effectiveToolStatus()}
                class={cn(
                  'inline-flex items-center rounded-pill border border-solid px-2 py-1 text-caption font-label',
                  {
                    'border-status-success-border bg-status-success-bg text-status-success-fg':
                      effectiveToolStatus() === 'ready',
                    'border-status-info-border bg-status-info-bg text-status-info-fg':
                      effectiveToolStatus() === 'installing',
                    'border-safety-error-border bg-safety-error-bg text-safety-error-fg':
                      effectiveToolStatus() === 'error',
                    'border-border-subtle bg-bg-subtle text-fg-secondary':
                      effectiveToolStatus() === 'not_installed',
                  },
                )}
              >
                {statusLabel()}
              </span>

              <div class="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!props.optionalTools || probing() || installing()}
                  onClick={() => {
                    void probePlaywright();
                  }}
                >
                  {t('browser.settings.playwrightRefresh')}
                </Button>
                <Show when={effectiveToolStatus() !== 'ready'}>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={installing()}
                    disabled={!props.optionalTools || installing()}
                    loadingLabel={t('browser.settings.playwrightStatusInstalling')}
                    onClick={() => {
                      void installPlaywright();
                    }}
                  >
                    {effectiveToolStatus() === 'error'
                      ? t('browser.settings.playwrightReinstall')
                      : t('browser.settings.playwrightInstall')}
                  </Button>
                </Show>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-2 rounded-control border border-solid border-border-subtle bg-bg-subtle px-3 py-2 text-caption text-fg-muted">
              <span class="font-code text-fg-primary">playwright-core</span>
              <span>•</span>
              <span>{t('browser.settings.playwrightNoBinariesNote')}</span>
              <Show when={playwrightSpec()?.version}>
                {(version) => <span class="ml-auto font-code text-fg-secondary">v{version()}</span>}
              </Show>
            </div>

            <Show when={displayedToolError()}>
              {(err) => (
                <div
                  role="alert"
                  class="rounded-control border border-solid border-safety-error-border bg-safety-error-bg px-3 py-2 text-caption text-safety-error-fg"
                >
                  {err()}
                </div>
              )}
            </Show>
          </div>
        </PropertyRow>

        <PropertyRow
          label={t('browser.settings.playwrightEnable')}
          settingId="browser.playwrightEnabled"
        >
          <Switch
            ariaLabel={t('browser.settings.playwrightEnable')}
            checked={props.settings.playwrightEnabled()}
            locale={props.locale}
            onChange={(checked) => {
              props.settings.savePlaywrightEnabled(checked);
            }}
          />
        </PropertyRow>
      </PropertyGroup>
    </div>
  );
}
