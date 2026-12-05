import { type JSX, Show } from 'solid-js';

/**
 * Tone of {@link InlineAlert}; both map to locked WCAG AA safety token families in
 * `styles/tokens.css` (`--ura-safety-error-*` / `--ura-safety-warning-*`).
 */
export type InlineAlertTone = 'error' | 'warning';

/**
 * Renders the 20x20 safety error circle-cross icon.
 *
 * Lives in the primitives layer (instead of `components/primitives/shared.tsx`) so
 * `{@link InlineAlert}` can pair it with `<PrimitiveErrorNote />` without a
 * components <-> primitives import cycle; `components/primitives/shared.tsx` re-exports it
 * as `ErrorIcon` for existing consumers (`ErrorBoundaryCard`, `Badge`).
 */
export function ErrorIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M7 7L13 13M13 7L7 13" />
    </svg>
  );
}

/**
 * Renders the 20x20 safety warning triangle icon (primitives-layer home, same rationale as {@link ErrorIcon}).
 */
export function WarningIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <path d="M10 2.5L18.5 17H1.5L10 2.5Z" />
      <path d="M10 8V12" />
      <circle cx="10" cy="14.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Props for {@link InlineAlert}. */
export interface InlineAlertProps {
  /** Alert body; a plain string or arbitrary JSX (both wrap, never truncate). */
  readonly message: JSX.Element | string;
  /** Safety token family to paint; defaults to `error`. */
  readonly tone?: InlineAlertTone;
  /** Trailing slot (e.g. a small Retry pill) rendered at the end of the row. */
  readonly action?: JSX.Element;
  /** Extra classes merged onto the container row. */
  readonly class?: string;
  /** Optional explicit id forwarded verbatim. */
  readonly id?: string;
}

const TONE_CONTAINER_CLASSES: Record<InlineAlertTone, string> = {
  error: 'border-safety-error-border bg-safety-error-bg text-safety-error-fg',
  warning: 'border-safety-warning-border bg-safety-warning-bg text-safety-warning-fg',
};

/**
 * @primitive InlineAlert
 * @invariants
 * - Single flex row (`role="alert"`) pairing the 20x20 safety icon with a wrapping message and an
 *   optional trailing `action` slot; no layout chrome, backdrop, or fixed widths.
 * - Styling uses only locked WCAG AA safety tokens (`--ura-safety-error-*` for the default `error`
 *   tone, `--ura-safety-warning-*` for `warning`) on a `rounded-field` surface with a `1px` solid border.
 * - The safety icons live in this primitives-layer file so `<PrimitiveErrorNote />`
 *   (`components/primitives/shared.tsx`) can render `<InlineAlert />` without a components <->
 *   primitives import cycle; zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers `<PrimitiveErrorNote />` (`components/primitives/shared.tsx`, including `<Button />` error notes), `AppearancePanel` load-error retry row, `ChatWorkspace` chat error banner, `AssignedHarnessesGrid` / `Composer` / `ModelPicker` no-harness warnings
 */
export function InlineAlert(props: InlineAlertProps): JSX.Element {
  const tone = (): InlineAlertTone => props.tone ?? 'error';
  return (
    <div
      id={props.id}
      role="alert"
      class={`flex items-center gap-2 rounded-field border border-solid px-3 py-2 text-caption font-ui ${TONE_CONTAINER_CLASSES[tone()]} ${props.class ?? ''}`}
    >
      <Show when={tone() === 'warning'} fallback={<ErrorIcon />}>
        <WarningIcon />
      </Show>
      <span class="min-w-0 flex-1 break-words">{props.message}</span>
      <Show when={props.action !== undefined}>
        <span class="ml-auto shrink-0">{props.action}</span>
      </Show>
    </div>
  );
}
