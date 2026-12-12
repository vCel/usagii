import type { JSX } from '@solidjs/web';
import { createSignal, For, Show } from 'solid-js';
import { Badge, Button, Input } from '../components/primitives';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import type { SupportedLocale } from '../i18n/types';
import type { QualificationSession } from '../lib/qualification-session';

export interface QualificationPanelProps {
  readonly session: QualificationSession;
  readonly locale?: SupportedLocale;
}

const SAMPLE_DIGEST = 'a'.repeat(64);
const SAMPLE_PUB_PEM = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAAAAA\n-----END PUBLIC KEY-----';

/** Accessible M10 panel for backups/restore, signed updates, and FTS5/CJK/stream benchmarks. */
export function QualificationPanel(props: QualificationPanelProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);

  const [backupId, setBackupId] = createSignal('backup-m10-manual');
  const [backupDir, setBackupDir] = createSignal('C:\\usagii\\backups');
  const [updateVersion, setUpdateVersion] = createSignal('0.2.0');

  const handleCreateBackup = (): void => {
    void props.session.createBackup({
      backupId: backupId().trim(),
      targetDir: backupDir().trim(),
    });
  };

  const handleRestoreBackup = (): void => {
    const id = backupId().trim();
    void props.session.restoreBackup({
      backupId: id,
      targetDbPath: `${backupDir().trim()}\\${id}-restored.db`,
      currentSchemaVersion: props.session.schemaVersion(),
      allowCleanTarget: false,
    });
  };

  const handleStageUpdate = (deferUntilDrain: boolean): void => {
    void props.session.stageUpdate({
      updateId: `upd-${updateVersion().trim()}`,
      targetVersion: updateVersion().trim(),
      protocolVersion: props.session.protocolVersion(),
      artifactBytesBase64: 'dXJhLWRlc2t0b3A=',
      artifactSha256: SAMPLE_DIGEST,
      signatureBase64: 'c2lnbmF0dXJl',
      publicKeyPem: SAMPLE_PUB_PEM,
      activeJobCount: deferUntilDrain ? 1 : 0,
      deferUntilDrain,
    });
  };

  const handleRunBenchmark = (): void => {
    void props.session.runBenchmark({
      benchmarkId: `bench-${Date.now()}`,
      corpusDocs: 300,
      streamCount: 6,
      tokensPerStream: 100,
    });
  };

  return (
    <section
      aria-label={t('qual.title')}
      class="w-full p-4 flex flex-col gap-4 bg-bg-canvas text-fg-primary font-ui"
    >
      <header class="flex flex-col gap-1">
        <h2 class="m-0 font-ui font-heading text-heading text-fg-primary">{t('qual.title')}</h2>
        <p class="m-0 text-body text-fg-secondary">{t('qual.subtitle')}</p>
        <div class="flex flex-wrap items-center gap-2">
          <Badge tone="info">
            {t('qual.versionsBadge', {
              schema: String(props.session.schemaVersion()),
              protocol: String(props.session.protocolVersion()),
            })}
          </Badge>
        </div>
      </header>

      <Show when={props.session.errorCode()}>
        {(code) => (
          <div
            role="alert"
            class="rounded-panel border border-solid border-safety-error-border bg-safety-error-bg p-3 text-caption text-safety-error-fg"
          >
            {t('qual.error.generic', { code: code() })}
          </div>
        )}
      </Show>

      <div class="rounded-panel border border-solid border-border-subtle bg-bg-elevated p-3 flex flex-col gap-3">
        <span class="text-body font-heading text-fg-primary">{t('qual.backup.heading')}</span>
        <Input
          id="qual-backup-id"
          label={t('qual.backup.idLabel')}
          value={backupId()}
          onInput={setBackupId}
        />
        <Input
          id="qual-backup-dir"
          label={t('qual.backup.dirLabel')}
          value={backupDir()}
          onInput={setBackupDir}
        />
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={handleCreateBackup}>
            {t('qual.backup.createAction')}
          </Button>
          <Button variant="secondary" onClick={handleRestoreBackup}>
            {t('qual.backup.restoreAction')}
          </Button>
        </div>
        <Show
          when={props.session.backups().length > 0}
          fallback={<p class="m-0 text-caption text-fg-muted">{t('qual.backup.empty')}</p>}
        >
          <For each={props.session.backups()}>
            {(bk) => (
              <div class="rounded-control border border-solid border-border-subtle bg-bg-surface p-2 flex items-center justify-between gap-2 text-caption">
                <span class="text-fg-primary">
                  {bk.backupId} · v{bk.schemaVersion} · {bk.sha256.slice(0, 12)}
                </span>
                <Badge tone={bk.verified ? 'success' : 'warning'}>
                  {bk.verified ? t('qual.status.verified') : t('qual.status.unverified')}
                </Badge>
              </div>
            )}
          </For>
        </Show>
      </div>

      <div class="rounded-panel border border-solid border-border-subtle bg-bg-elevated p-3 flex flex-col gap-3">
        <span class="text-body font-heading text-fg-primary">{t('qual.update.heading')}</span>
        <Input
          id="qual-update-version"
          label={t('qual.update.versionLabel')}
          value={updateVersion()}
          onInput={setUpdateVersion}
        />
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => handleStageUpdate(false)}>
            {t('qual.update.stageAction')}
          </Button>
          <Button variant="secondary" onClick={() => handleStageUpdate(true)}>
            {t('qual.update.deferAction')}
          </Button>
        </div>
        <Show when={props.session.updateState()}>
          {(upd) => (
            <div class="rounded-control border border-solid border-border-subtle bg-bg-surface p-2 text-caption text-fg-secondary">
              {t('qual.update.stateRow', {
                version: upd().targetVersion,
                status: upd().status,
              })}
            </div>
          )}
        </Show>
      </div>

      <div class="rounded-panel border border-solid border-border-subtle bg-bg-elevated p-3 flex flex-col gap-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-body font-heading text-fg-primary">{t('qual.bench.heading')}</span>
          <Button variant="secondary" onClick={handleRunBenchmark}>
            {t('qual.bench.runAction')}
          </Button>
        </div>
        <Show
          when={props.session.latestBenchmark()}
          fallback={<p class="m-0 text-caption text-fg-muted">{t('qual.bench.empty')}</p>}
        >
          {(report) => (
            <div class="rounded-control border border-solid border-border-subtle bg-bg-surface p-2 text-caption text-fg-secondary">
              {t('qual.bench.summary', {
                warmMs: String(report().warmFtsMs),
                p95Ms: String(report().streamP95Ms),
                zhHits: String(report().cjkChineseHits),
                jaHits: String(report().cjkJapaneseHits),
              })}
            </div>
          )}
        </Show>
      </div>
    </section>
  );
}
