import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { ChevronRight } from '../icon';

/** Action entry rendered inside {@link PaneLauncher}. */
export interface PaneLauncherItem {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly icon?: () => JSX.Element;
  readonly onSelect: () => void;
}

/** Props for {@link PaneLauncher}. */
export interface PaneLauncherProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly items: readonly PaneLauncherItem[];
}

/**
 * @primitive PaneLauncher
 * @invariants
 * - Zero `features/*` imports; receives generic launcher items from the host or registry.
 * - Uses a restrained vertical list-row grammar (`8px` row radius, `size-8` icon wells, full readable descriptors that wrap rather than truncate) with no nested cards.
 * - Overflow-safe centering: the root is `min-h-full` (`items-start`) and the list centers with `my-auto`, so a pane
 *   shorter than the list scrolls from the top instead of clipping the title above the scroll origin.
 * @consumers `RightPaneRegistry` `'new-tab'` view (`AppShell.tsx`: `preview`, `terminal`, `side-chat`, `git`, `git-history`;
 *   File Explorer and Context Inspector are no longer offered here or in the `+` menu), future empty bottom-drawer or plugin workspace slots
 */
export function PaneLauncher(props: PaneLauncherProps): JSX.Element {
  return (
    <div data-pane-launcher="true" class="min-h-full flex items-start justify-center p-6">
      <div class="ura-pane-launcher my-auto flex flex-col gap-4">
        <div class="flex flex-col gap-1 px-2">
          <h2 class="m-0 text-body font-heading text-fg-primary">{props.title}</h2>
          <Show when={props.subtitle}>
            <p class="m-0 text-caption text-fg-muted">{props.subtitle}</p>
          </Show>
        </div>
        <ul class="m-0 p-0 list-none flex flex-col gap-1">
          <For each={props.items}>
            {(item) => (
              <li>
                <button
                  type="button"
                  onClick={() => item.onSelect()}
                  class="ura-pane-launcher-row w-full flex items-center gap-3 px-3 py-2 border border-solid border-transparent bg-transparent hover:bg-element-fill-hover active:bg-element-fill-selected text-left cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                >
                  <Show when={item.icon}>
                    {(renderIcon) => (
                      <span
                        aria-hidden="true"
                        class="size-8 rounded-control bg-element-fill-rest inline-flex items-center justify-center shrink-0 text-fg-secondary"
                      >
                        {renderIcon()()}
                      </span>
                    )}
                  </Show>
                  <span class="min-w-0 flex-1 flex flex-col">
                    <span class="text-caption font-label text-fg-primary truncate">
                      {item.label}
                    </span>
                    <span class="text-caption text-fg-muted">{item.description}</span>
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    class="ura-pane-launcher-chevron w-4 h-4 stroke-icon text-fg-muted shrink-0"
                  />
                </button>
              </li>
            )}
          </For>
        </ul>
      </div>
    </div>
  );
}
