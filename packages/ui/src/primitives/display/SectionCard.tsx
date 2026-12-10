import type { JSX } from '@solidjs/web';
import { createSignal, createUniqueId, Show } from 'solid-js';
import { ChevronRight } from '../icon';
import { Collapse } from '../motion';

/** Props for {@link SectionCard}. */
export interface SectionCardProps {
  /** Accessible landmark label (`aria-label` on the outer `<section>`). */
  readonly ariaLabel: string;
  /** Standard card title (used for idle, static-header, and collapsible modes). */
  readonly title?: JSX.Element;
  /** Right-aligned header metadata (e.g. count badge or active status). */
  readonly trailing?: JSX.Element;
  /** Optional custom header replacing the standard title/trailing row (non-idle, non-collapsible). */
  readonly header?: JSX.Element;
  /** Compact single-row idle card (`.ura-ctx-card-idle`) shown when the section has no body content. */
  readonly idle?: boolean;
  /** When true (and not `idle`), turns the header into an animated disclosure backed by `<Collapse />`. */
  readonly collapsible?: boolean;
  /** Controlled expanded state when `collapsible` is true. */
  readonly open?: boolean;
  /** Initial expanded state for uncontrolled collapsible cards (defaults to `true`). */
  readonly defaultOpen?: boolean;
  /** Called whenever a collapsible card toggles. */
  readonly onOpenChange?: (open: boolean) => void;
  /** Optional ref callback for the outer `<section>`. */
  readonly ref?: (el: HTMLElement) => void;
  readonly children?: JSX.Element;
}

/**
 * @primitive SectionCard
 * @invariants
 * - Shared recessed card surface (`.ura-ctx-card`, `--ura-bg-subtle`, `--ura-border-subtle`, `--ura-radius-card`) supporting three modes: compact single-row `idle`, titled static/custom-header, and `collapsible` disclosure backed by `<Collapse />`.
 * - Collapsible headers expose `aria-expanded` / `aria-controls` and rotate `<ChevronRight />` `90deg` via `.ura-ctx-chevron` + `.ura-chevron`.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports; owns no feature state.
 * @consumers `<ProjectDetailsCard />`, `<TaskListCard />`, `<SubagentsListCard />`, future Inspector / Drawer summary cards
 */
export function SectionCard(props: SectionCardProps): JSX.Element {
  const bodyId = createUniqueId();
  const [uncontrolledOpen, setUncontrolledOpen] = createSignal(props.defaultOpen ?? true);
  const isControlled = (): boolean => props.open !== undefined;
  const isOpen = (): boolean => (isControlled() ? Boolean(props.open) : uncontrolledOpen());

  const toggle = (): void => {
    const next = !isOpen();
    if (!isControlled()) {
      setUncontrolledOpen(next);
    }
    props.onOpenChange?.(next);
  };

  return (
    <Show
      when={!props.idle}
      fallback={
        <section
          ref={props.ref}
          class="ura-ctx-card ura-ctx-card-idle"
          data-section-card="idle"
          aria-label={props.ariaLabel}
        >
          <span class="ura-ctx-card-title">{props.title}</span>
          {props.trailing}
        </section>
      }
    >
      <section
        ref={props.ref}
        class="ura-ctx-card"
        data-section-card={props.collapsible ? (isOpen() ? 'open' : 'collapsed') : 'open'}
        aria-label={props.ariaLabel}
      >
        <Show
          when={props.collapsible}
          fallback={
            <>
              <Show
                when={props.header}
                fallback={
                  <Show when={props.title !== undefined || props.trailing !== undefined}>
                    <header class="ura-ctx-card-header">
                      <span class="ura-ctx-card-title">{props.title}</span>
                      {props.trailing}
                    </header>
                  </Show>
                }
              >
                {(customHeader) => customHeader()}
              </Show>
              {props.children}
            </>
          }
        >
          <button
            type="button"
            aria-expanded={isOpen() ? 'true' : 'false'}
            aria-controls={bodyId}
            onClick={toggle}
            class="ura-ctx-changes-toggle"
          >
            <span class="ura-ctx-changes-left">
              <span class="ura-ctx-card-title">{props.title}</span>
              <ChevronRight
                class="ura-ctx-chevron ura-chevron stroke-icon"
                data-open={isOpen() ? 'true' : 'false'}
                aria-hidden="true"
              />
            </span>
            {props.trailing}
          </button>

          <Collapse id={bodyId} open={isOpen()}>
            {props.children}
          </Collapse>
        </Show>
      </section>
    </Show>
  );
}
