import type { JSX } from '@solidjs/web';
import { Errored, Show } from 'solid-js';
import { ErrorIcon } from '../../components/primitives/shared';
import { PillButton } from './PillButton';

/** Props for {@link ErrorBoundaryCard}. */
export interface ErrorBoundaryCardProps {
  readonly title?: string;
  readonly retryLabel?: string;
  readonly onReset?: () => void;
  readonly children: JSX.Element;
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  if (typeof err === 'string' && err.trim().length > 0) {
    return err;
  }
  return 'An unexpected error occurred while rendering this surface.';
}

/**
 * @primitive ErrorBoundaryCard
 * @invariants
 * - Isolates runtime rendering errors in plugins, mods, inline blocks, or pane views using Solid 2.0 `<Errored>`.
 * - Uses locked `--ura-safety-error-*` tokens and pill retry action so failures never crash the workspace shell.
 * @consumers `<PaneContainer />`, `<BottomDrawerHost />`, `<SecondaryDrawerHost />`, `<ModalHost />`, `<InlineBlockHost />`, plugin/mod mounts
 */
export function ErrorBoundaryCard(props: ErrorBoundaryCardProps): JSX.Element {
  return (
    <Errored
      fallback={(err, reset) => (
        <div
          role="alert"
          data-error-boundary-card="true"
          class="flex flex-col gap-3 rounded-control border border-solid border-safety-error-border bg-safety-error-bg p-4 text-safety-error-fg font-ui"
        >
          <div class="flex items-start gap-2">
            <ErrorIcon />
            <div class="min-w-0 flex-1 flex flex-col gap-1">
              <span class="text-body font-heading text-safety-error-fg">
                {props.title ?? 'Surface failed to render'}
              </span>
              <span class="text-caption font-code text-fg-secondary break-words">
                {formatErrorMessage(err())}
              </span>
            </div>
          </div>
          <Show when={props.retryLabel !== undefined || props.onReset !== undefined}>
            <div class="flex items-center justify-end">
              <PillButton
                variant="secondary"
                onClick={() => {
                  props.onReset?.();
                  reset();
                }}
              >
                {props.retryLabel ?? 'Retry'}
              </PillButton>
            </div>
          </Show>
        </div>
      )}
    >
      {props.children}
    </Errored>
  );
}
