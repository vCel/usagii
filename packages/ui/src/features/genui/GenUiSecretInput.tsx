import type { JSX } from '@solidjs/web';
import { invoke } from '@tauri-apps/api/core';
import type { UiActionRejectionCode } from '@usagii/shared';
import { createSignal, Show } from 'solid-js';
import { Badge } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { GenUiBlockStatus } from '../../lib/genui-store';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { GenUiResponseBar } from './GenUiResponseBar';

export interface GenUiSecretInputProps {
  readonly title: string;
  readonly envVar?: string;
  readonly description?: string;
  readonly submitLabel?: string;
  readonly status: GenUiBlockStatus;
  readonly submittedValue?: unknown;
  readonly rejectionCode?: UiActionRejectionCode;
  readonly turnActive: boolean;
  /** Receives only the private-pipe reference or `{ dismissed: true }`. */
  readonly onSubmit: (value: Record<string, unknown>) => Promise<void>;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/** Opens native credential entry and submits only its one-shot reference. */
export function GenUiSecretInput(props: GenUiSecretInputProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [prompting, setPrompting] = createSignal(false);
  const [localError, setLocalError] = createSignal<string | undefined>(undefined);
  let pendingNote: string | undefined;

  const isDismissed = (): boolean =>
    props.status === 'submitted' &&
    typeof props.submittedValue === 'object' &&
    props.submittedValue !== null &&
    (props.submittedValue as Record<string, unknown>).dismissed === true;

  const isSubmitted = (): boolean => props.status === 'submitted' && !isDismissed();
  const isSettled = (): boolean =>
    props.status === 'submitted' ||
    props.status === 'aborted' ||
    props.rejectionCode === 'stale_action' ||
    props.rejectionCode === 'wrong_turn' ||
    props.rejectionCode === 'not_found';

  const isBusy = (): boolean => prompting() || props.status === 'submitting';
  const isDisabled = (): boolean =>
    isSettled() || isBusy() || (!props.turnActive && props.status !== 'ready');

  const handleSubmit = (event: SubmitEvent): void => {
    event.preventDefault();
    if (isDisabled()) return;
    setLocalError(undefined);
    setPrompting(true);
    const note = pendingNote?.trim();
    void invoke<string | null>('genui_secret_prompt')
      .then(async (inputRef) => {
        if (!inputRef) return;
        await props.onSubmit({
          inputRef,
          ...(props.envVar ? { envVar: props.envVar } : {}),
          ...(note ? { note } : {}),
        });
      })
      .catch(() => setLocalError('Could not submit the secret through the native prompt.'))
      .finally(() => setPrompting(false));
  };

  const errorMessage = (): string | undefined => {
    if (localError()) return localError();
    if (props.status !== 'rejected' || !props.rejectionCode) return undefined;
    return t(`genui.error.${props.rejectionCode}`);
  };

  return (
    <EmbeddedSection
      title={props.title}
      subtitle={props.description}
      badge={
        <Badge tone={isDismissed() ? 'neutral' : isSubmitted() ? 'success' : 'warning'}>
          {isDismissed()
            ? 'Dismissed'
            : isSubmitted()
              ? 'Provided · Redacted'
              : 'Ephemeral · Never logged'}
        </Badge>
      }
      onQuote={props.onQuote}
    >
      <form class="flex flex-col gap-3" onSubmit={handleSubmit}>
        <Show
          when={!isSubmitted() && !isDismissed()}
          fallback={
            <Show when={isSubmitted()}>
              <div class="ura-genui-secret-receipt" data-secret-redacted="true">
                <span class="font-code text-caption text-fg-primary">••••••••••••</span>
                <span class="text-caption text-fg-muted">Held briefly in engine memory</span>
              </div>
            </Show>
          }
        >
          <div class="flex flex-col gap-2">
            <Show when={props.envVar}>
              {(envVar) => (
                <div class="flex items-center gap-2">
                  <span class="ura-genui-arch-chip">{envVar()}</span>
                  <span class="text-caption text-fg-muted">
                    Scoped to current turn · never persisted to transcript
                  </span>
                </div>
              )}
            </Show>

            <Show when={errorMessage()}>{(message) => <p role="alert">{message()}</p>}</Show>
          </div>
        </Show>

        <GenUiResponseBar
          submitType="submit"
          submitLabel={isBusy() ? t('genui.submitting') : (props.submitLabel ?? 'Provide secret')}
          loading={isBusy()}
          settled={isSubmitted() || isDismissed()}
          dismissed={isDismissed()}
          settledSummary={
            isDismissed()
              ? 'Dismissed — agent notified that no secret was provided.'
              : 'Ephemeral secret delivered for this turn only.'
          }
          notePlaceholder="Optional non-secret note for the agent…"
          disabled={isDisabled()}
          onNoteChange={(val) => {
            pendingNote = val;
          }}
          onDismiss={(note) => {
            void props.onSubmit({
              dismissed: true,
              ...(note ? { note } : {}),
            });
          }}
        />
      </form>
    </EmbeddedSection>
  );
}
