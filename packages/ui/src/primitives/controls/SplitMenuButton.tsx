import type { JSX } from '@solidjs/web';
import { createSignal, For, Show } from 'solid-js';
import { POPOVER_ITEM_BASE_CLASS } from '../../components/primitives/shared';
import { cn } from '../../lib/cn';
import { Check, ChevronDown } from '../icon';
import { GlassPopover } from '../overlay/GlassPopover';

/** One option in the {@link SplitMenuButton} menu. */
export interface SplitMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: () => JSX.Element;
  /** Optional menu section header; a hairline divider renders automatically between sections. */
  readonly section?: string;
  /** Optional subtle trailing hint or default marker. */
  readonly hint?: string;
  /** Marks the option the primary action uses (shown as "default"). */
  readonly isDefault?: boolean;
  /** Shows a trailing checkmark for toggleable menu actions. */
  readonly checked?: boolean;
  readonly disabled?: boolean;
}

/** Props for {@link SplitMenuButton}. */
export interface SplitMenuButtonProps {
  /** Accessible name and tooltip of the primary action. */
  readonly label: string;
  /** Optional visible text rendered beside `icon` on the primary half (e.g., `"Open"`). */
  readonly textLabel?: string;
  readonly icon: () => JSX.Element;
  readonly onClick: () => void;
  /** Accessible name of the chevron that opens the menu. */
  readonly menuLabel: string;
  readonly items: readonly SplitMenuItem[];
  readonly onSelect: (id: string) => void;
  readonly defaultTag?: string;
  readonly disabled?: boolean;
  readonly class?: string;
}

const HALF_CLASS =
  'inline-flex items-center justify-center leading-none border-0 bg-transparent text-fg-secondary hover:text-fg-primary hover:bg-element-fill-hover active:bg-element-fill-selected disabled:text-fg-disabled disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors duration-fast cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

/**
 * @primitive SplitMenuButton
 * @invariants
 * - One borderless tonal `9999px` pill (`width: fit-content`) split in two: the primary action (left, icon-only or `textLabel`) runs the default;
 *   the joined chevron (right) opens an origin-blooming `<GlassPopover role="menu" />` of alternatives.
 * - The menu is hidden when there are no items; the primary action still works.
 * - The halves share one elevated pill surface divided by a soft inset hairline (`.ura-split-menu`).
 * - Supports optional `section` dividers and `checked` toggle rows without leaking domain concepts.
 * @consumers Terminal "new terminal" + profile picker (`features/terminal`), File Preview "Open | v" desktop-app picker, future browser/composer split actions
 */
export function SplitMenuButton(props: SplitMenuButtonProps): JSX.Element {
  const [open, setOpen] = createSignal(false);
  let chevronEl: HTMLButtonElement | undefined;
  const isLabeled = (): boolean => Boolean(props.textLabel);

  return (
    <div
      data-split-menu-button="true"
      data-labeled={isLabeled() ? 'true' : undefined}
      data-open={open() ? 'true' : undefined}
      class={cn(
        'ura-split-menu relative inline-flex items-center rounded-pill shrink-0',
        isLabeled() && 'ura-split-menu-labeled',
        props.class,
      )}
    >
      <button
        type="button"
        aria-label={props.label}
        title={props.label}
        data-ripple={!props.disabled ? 'true' : undefined}
        disabled={props.disabled}
        onClick={() => props.onClick()}
        class={cn(
          HALF_CLASS,
          isLabeled()
            ? 'h-8 pl-3 pr-2.5 gap-1.5 text-caption font-label text-fg-primary rounded-l-pill'
            : 'ura-pane-bar-btn p-0 rounded-l-pill',
          props.items.length === 0 && 'rounded-r-pill',
        )}
      >
        {props.icon()}
        <Show when={props.textLabel}>{(text) => <span class="leading-none">{text()}</span>}</Show>
      </button>
      <Show when={props.items.length > 0}>
        <button
          ref={chevronEl}
          type="button"
          aria-label={props.menuLabel}
          title={props.menuLabel}
          aria-haspopup="menu"
          aria-expanded={open() ? 'true' : 'false'}
          data-open={open() ? 'true' : undefined}
          data-ripple={!props.disabled ? 'true' : undefined}
          disabled={props.disabled}
          onClick={() => setOpen((prev) => !prev)}
          class={cn(
            HALF_CLASS,
            'ura-split-menu-chevron relative rounded-r-pill',
            isLabeled() && 'h-8 w-8',
          )}
        >
          <ChevronDown
            class="ura-chevron w-3 h-3 stroke-icon shrink-0"
            data-open={open() ? 'true' : undefined}
            aria-hidden="true"
          />
        </button>
        <GlassPopover
          open={open()}
          onClose={() => setOpen(false)}
          role="menu"
          ariaLabel={props.menuLabel}
          placement="down"
          align="end"
          shadow
          originBloom
          anchorEl={() => chevronEl}
          class="ura-split-menu-popover p-1.5 flex flex-col gap-1"
        >
          <For each={props.items}>
            {(item, idx) => {
              const prevSection = () => (idx() > 0 ? props.items[idx() - 1]?.section : undefined);
              const showDivider = () => idx() > 0 && item.section !== prevSection();
              const showHeading = () => Boolean(item.section) && item.section !== prevSection();
              return (
                <>
                  <Show when={showDivider()}>
                    <hr class="ura-thread-menu-sep" />
                  </Show>
                  <Show when={showHeading()}>
                    <div class="ura-cmp-section" aria-hidden="true">
                      {item.section}
                    </div>
                  </Show>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    aria-disabled={item.disabled ? 'true' : undefined}
                    style={{ '--ura-row-i': idx() }}
                    onClick={() => {
                      if (item.disabled) return;
                      setOpen(false);
                      props.onSelect(item.id);
                    }}
                    class={cn(
                      'ura-cascade-row',
                      POPOVER_ITEM_BASE_CLASS,
                      !item.disabled
                        ? 'text-fg-primary bg-transparent hover:bg-element-fill-hover active:bg-element-fill-selected'
                        : 'text-fg-disabled bg-transparent cursor-not-allowed',
                    )}
                  >
                    <span class="inline-flex items-center gap-2 min-w-0 flex-1">
                      <Show when={item.icon}>{(renderIcon) => renderIcon()()}</Show>
                      <span class="truncate">{item.label}</span>
                    </span>
                    <Show when={item.isDefault || item.hint}>
                      <span class="text-caption text-fg-muted shrink-0">
                        {item.isDefault ? (props.defaultTag ?? 'default') : item.hint}
                      </span>
                    </Show>
                    <Show when={item.checked}>
                      <Check
                        class="stroke-icon w-3.5 h-3.5 text-accent-fg shrink-0"
                        aria-hidden="true"
                      />
                    </Show>
                  </button>
                </>
              );
            }}
          </For>
        </GlassPopover>
      </Show>
    </div>
  );
}
