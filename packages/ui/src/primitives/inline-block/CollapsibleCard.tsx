import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, createUniqueId, Show, untrack } from 'solid-js';
import { ChevronRight } from '../icon';

/** Props for {@link CollapsibleCard}. */
export interface CollapsibleCardProps {
  readonly id?: string;
  readonly title: JSX.Element;
  readonly subtitle?: JSX.Element;
  readonly icon?: JSX.Element;
  readonly statusBadge?: JSX.Element;
  readonly actions?: JSX.Element;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  /** When true, body children are not mounted until the first time the card opens. */
  readonly lazy?: boolean;
  /** Visual surface preset: `'default'` (borderless tonal card) or `'inline'` (transparent at rest, harmonized with Thought/Tool Calls). */
  readonly variant?: 'default' | 'inline';
  readonly onOpenChange?: (open: boolean) => void;
  readonly children: JSX.Element;
}

/**
 * @primitive CollapsibleCard
 * @invariants
 * - Uses the shared CSS grid accordion; when `lazy` is true, body mounts on first open and stays mounted for smooth close transitions (inert while closed).
 * - Full-bleed edge-to-edge header trigger exposes `aria-expanded` and `aria-controls`, with independent `z-index` status and action slots.
 * @consumers `<InlineBlockHost />`, Reasoning Pill, Subagent Card, Inline Diff Card, Approval Gate, JIT Tool Install
 */
export function CollapsibleCard(props: CollapsibleCardProps): JSX.Element {
  const bodyId = createUniqueId();
  const headingId = createUniqueId();
  const [uncontrolledOpen, setUncontrolledOpen] = createSignal(props.defaultOpen ?? true);
  const isControlled = (): boolean => props.open !== undefined;
  const isOpen = (): boolean => (isControlled() ? Boolean(props.open) : uncontrolledOpen());
  const [hasOpened, setHasOpened] = createSignal(untrack(isOpen));

  createEffect(isOpen, (open) => {
    if (open && !untrack(hasOpened)) {
      setHasOpened(true);
    }
  });

  const toggle = (): void => {
    const next = !isOpen();
    if (!isControlled()) {
      setUncontrolledOpen(next);
    }
    props.onOpenChange?.(next);
  };

  const isInline = (): boolean => props.variant === 'inline';

  return (
    <section
      id={props.id}
      aria-labelledby={headingId}
      data-collapsible-card="true"
      data-variant={props.variant ?? 'default'}
      data-open={isOpen() ? 'true' : 'false'}
      class={
        isInline()
          ? 'ura-collapsible-inline font-ui'
          : 'rounded-panel bg-bg-subtle overflow-hidden font-ui'
      }
    >
      <div
        class={
          isInline()
            ? 'ura-collapsible-inline-hdr'
            : 'relative flex items-center justify-between gap-2 px-3.5 py-2.5 transition-colors duration-fast ease-motion hover:bg-element-fill-hover'
        }
      >
        <button
          type="button"
          aria-expanded={isOpen() ? 'true' : 'false'}
          aria-controls={bodyId}
          onClick={toggle}
          class="flex-1 min-w-0 flex items-center gap-2 border-0 bg-transparent text-left text-fg-primary cursor-pointer rounded-row focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring"
        >
          <Show when={!isInline()}>
            <ChevronRight
              class="w-4 h-4 stroke-icon shrink-0 text-fg-muted ura-chevron"
              style={{ '--ura-chevron-open-angle': '90deg' }}
              data-open={isOpen() ? 'true' : 'false'}
              aria-hidden="true"
            />
          </Show>
          <Show when={props.icon}>{(icon) => <span class="shrink-0">{icon()}</span>}</Show>
          <span class="min-w-0 flex-1 flex items-center gap-2">
            <span id={headingId} class="text-caption font-heading text-fg-primary truncate">
              {props.title}
            </span>
            <Show when={props.subtitle}>
              {(subtitle) => (
                <span class="text-caption font-code text-fg-muted truncate">{subtitle()}</span>
              )}
            </Show>
          </span>
        </button>

        <div class="flex items-center gap-2 shrink-0">
          <Show when={props.statusBadge}>{(badge) => badge()}</Show>
          <Show when={props.actions}>{(actions) => actions()}</Show>
          <Show when={isInline()}>
            <ChevronRight
              class="w-4 h-4 stroke-icon shrink-0 text-fg-muted ura-chevron pointer-events-none"
              style={{ '--ura-chevron-open-angle': '90deg' }}
              data-open={isOpen() ? 'true' : 'false'}
              aria-hidden="true"
            />
          </Show>
        </div>
      </div>

      <div
        id={bodyId}
        class="ura-accordion"
        data-open={isOpen() ? 'true' : 'false'}
        aria-hidden={isOpen() ? undefined : 'true'}
        inert={!isOpen()}
      >
        <div>
          <div class={isInline() ? 'ura-collapsible-inline-body' : 'px-2.5 pb-2.5 pt-0.5'}>
            <Show when={!props.lazy || isOpen() || hasOpened()}>{props.children}</Show>
          </div>
        </div>
      </div>
    </section>
  );
}
