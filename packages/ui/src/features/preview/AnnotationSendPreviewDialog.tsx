import type { JSX } from '@solidjs/web';
import type { AnnotationSendPreview } from '@usagii/shared';
import { Show } from 'solid-js';
import { Button, Dialog } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { CatalogKey, SupportedLocale } from '../../i18n/types';

export interface AnnotationSendPreviewDialogProps {
  readonly open: boolean;
  readonly preview: AnnotationSendPreview | null;
  readonly busy?: boolean;
  readonly locale?: SupportedLocale;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

/** Explicit confirmation dialog verifying exact region, hash, and redacted note before persisting/sending. */
export function AnnotationSendPreviewDialog(props: AnnotationSendPreviewDialogProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const key = (id: string): CatalogKey => id as CatalogKey;

  const regionText = (preview: AnnotationSendPreview): string =>
    t(key('preview.dialog.region'), {
      x: Math.round(preview.boundingRegionCss.x),
      y: Math.round(preview.boundingRegionCss.y),
      w: Math.round(preview.boundingRegionCss.width),
      h: Math.round(preview.boundingRegionCss.height),
    });

  return (
    <Dialog
      open={props.open}
      title={t(key('preview.dialog.title'))}
      description={t(key('preview.dialog.description'))}
      locale={props.locale}
      onClose={props.onCancel}
      actions={
        <>
          <Button variant="ghost" locale={props.locale} onClick={props.onCancel}>
            {t(key('preview.dialog.cancel'))}
          </Button>
          <Button
            variant="primary"
            loading={Boolean(props.busy)}
            locale={props.locale}
            onClick={props.onConfirm}
          >
            {t(key('preview.dialog.confirm'))}
          </Button>
        </>
      }
    >
      <Show when={props.preview}>
        {(current) => (
          <div class="flex flex-col gap-2 font-ui text-body text-fg-primary">
            <p class="m-0">{regionText(current())}</p>
            <p class="m-0">
              {t(key('preview.dialog.shapeCount'), { count: current().shapeCount })}
            </p>
            <p class="m-0 font-code text-code text-fg-secondary">
              {t(key('preview.dialog.frameHash'), {
                hash: current().screenshotHash.slice(0, 16),
              })}
            </p>
            <div class="flex flex-col gap-1 p-2 rounded-control bg-bg-canvas border border-solid border-border-subtle">
              <span class="font-label text-caption text-fg-muted">
                {t(key('preview.dialog.noteLabel'))}
              </span>
              <span class="m-0 text-body text-fg-primary">{current().redactedText}</span>
            </div>
            <p class="m-0 p-2 rounded-control bg-safety-warning-bg border border-solid border-safety-warning-border text-caption text-safety-warning-fg">
              {t(key('preview.dialog.noAutoForward'))}
            </p>
          </div>
        )}
      </Show>
    </Dialog>
  );
}
