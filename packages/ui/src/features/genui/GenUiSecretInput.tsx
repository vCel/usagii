import type { UiActionRejectionCode } from '@usagii/shared';
import { createSignal, type JSX, Show } from 'solid-js';
import { Badge, Button, Input } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { GenUiBlockStatus } from '../../lib/genui-store';
import { Lock, LockOpen } from '../../primitives/icon';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { GenUiResponseBar } from './GenUiResponseBar';

export interface GenUiSecretInputProps {
  readonly title: string;
  readonly envVar?: string;
  readonly description?: string;
  readonly placeholder?: string;
  readonly submitLabel?: string;
  readonly status: GenUiBlockStatus;
  readonly submittedValue?: unknown;
  readonly rejectionCode?: UiActionRejectionCode;
  readonly turnActive: boolean;
  /** Receives the ephemeral value (never persisted by this component) or `{ dismissed: true }`. */
  readonly onSubmit: (value: Record<string, unknown>) => Promise<void>;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

function maskSecretTail(raw: string): string {
  const trimmed = raw.trim();
  const tail = trimmed.length >= 4 ? trimmed.slice(-4) : '••••';
  return `••••••••••••${tail}`;
}

/**
 * Ephemeral secret prompt (`SecretInput`) for API keys / tokens: immediately scrubs the raw value
 * from DOM and Solid signal state on submission and settles into a masked, non-copyable receipt.
 */
export function GenUiSecretInput(props: GenUiSecretInputProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [draft, setDraft] = createSignal('');
  const [revealed, setRevealed] = createSignal(false);
  const [localError, setLocalError] = createSignal<string | undefined>(undefined);
  const [localSubmittedMask, setLocalSubmittedMask] = createSignal<string | null>(null);
  const [localDismissed, setLocalDismissed] = createSignal(false);
  let pendingNote: string | undefined;

  const isDismissed = (): boolean =>
    localDismissed() ||
    (typeof props.submittedValue === 'object' &&
      props.submittedValue !== null &&
      (props.submittedValue as Record<string, unknown>).dismissed === true);

  const isRejected = (): boolean =>
    props.status === 'rejected' || props.rejectionCode !== undefined;

  const isSubmitted = (): boolean =>
    !isRejected() && (props.status === 'submitted' || localSubmittedMask() !== null);
  const isSettled = (): boolean =>
    isSubmitted() ||
    isDismissed() ||
    props.status === 'aborted' ||
    props.rejectionCode === 'stale_action' ||
    props.rejectionCode === 'wrong_turn' ||
    props.rejectionCode === 'not_found';

  const isBusy = (): boolean => props.status === 'submitting';
  const isDisabled = (): boolean =>
    isSettled() || isBusy() || (!props.turnActive && props.status !== 'ready');

  const handleSubmit = (event: SubmitEvent): void => {
    event.preventDefault();
    if (isDisabled()) return;
    const raw = draft().trim();
    if (!raw) {
      setLocalError('Enter a non-empty secret value or click Dismiss.');
      return;
    }
    const masked = maskSecretTail(raw);
    // Immediately scrub raw secret from UI state before dispatching.
    setDraft('');
    setRevealed(false);
    setLocalError(undefined);
    const note = pendingNote?.trim();
    void Promise.resolve(
      props.onSubmit({
        ephemeralValue: raw,
        maskedPreview: masked,
        ...(props.envVar ? { envVar: props.envVar } : {}),
        ...(note ? { note } : {}),
      }),
    )
      .then(() => {
        if (props.status !== 'rejected' && props.rejectionCode === undefined) {
          setLocalSubmittedMask(masked);
        }
      })
      .catch(() => {
        setLocalError('Submission was rejected; the secret was scrubbed from this field.');
      });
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
                <span class="font-code text-caption text-fg-primary">
                  {localSubmittedMask() ?? '••••••••••••'}
                </span>
                <span class="text-caption text-fg-muted">
                  Held for this turn only · scrubbed from UI state
                </span>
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

            <div class="flex items-start gap-2">
              <div class="flex-1 min-w-0">
                <Input
                  label={props.title}
                  hideLabel
                  type={revealed() ? 'text' : 'password'}
                  autocomplete="off"
                  spellcheck={false}
                  value={draft()}
                  placeholder={props.placeholder ?? 'Enter secret value…'}
                  disabled={isDisabled()}
                  error={errorMessage()}
                  onInput={(val) => {
                    setDraft(val);
                    if (val.trim().length > 0) setLocalError(undefined);
                  }}
                />
              </div>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                disabled={isDisabled()}
                ariaLabel={revealed() ? 'Hide secret' : 'Show secret'}
                onClick={() => setRevealed((prev) => !prev)}
              >
                {revealed() ? (
                  <LockOpen class="w-4 h-4 stroke-icon" aria-hidden="true" />
                ) : (
                  <Lock class="w-4 h-4 stroke-icon" aria-hidden="true" />
                )}
              </Button>
            </div>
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
            setDraft('');
            setRevealed(false);
            setLocalDismissed(true);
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
