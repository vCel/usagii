import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { Badge, Button } from '../../components/primitives';
import { X } from '../../primitives/icon';
import type { GenUiQuotedReference } from './GenUiQuotePopover';

/** Props for {@link GenUiReferencedTray}. */
export interface GenUiReferencedTrayProps {
  readonly references: readonly GenUiQuotedReference[];
  readonly onRemove: (id: string) => void;
  readonly onClearAll: () => void;
}

/**
 * Docked "Referenced blocks" tray mounted directly above `.ura-chat-composer-shell` whenever the
 * user has quoted one or more GenUI blocks into the composer.
 */
export function GenUiReferencedTray(props: GenUiReferencedTrayProps): JSX.Element {
  return (
    <Show when={props.references.length > 0}>
      <section
        class="ura-genui-refs-tray"
        aria-label="Referenced blocks"
        data-genui-refs-tray="true"
      >
        <div class="ura-genui-refs-head">
          <span class="text-caption font-heading text-fg-muted">
            {`Referenced blocks (${props.references.length})`}
          </span>
          <Button size="xs" variant="ghost" onClick={props.onClearAll}>
            Clear all
          </Button>
        </div>

        <div class="ura-genui-refs-list">
          <For each={props.references}>
            {(ref) => (
              <div class="ura-genui-ref-item">
                <div class="ura-genui-ref-body">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <Badge tone="info">{ref.kind}</Badge>
                    <span class="text-caption font-heading text-fg-primary truncate">
                      {ref.title}
                    </span>
                  </div>
                  <Show when={ref.comment}>
                    {(comment) => (
                      <p class="text-caption text-fg-secondary m-0 break-words">{comment()}</p>
                    )}
                  </Show>
                </div>
                <Button
                  size="xs"
                  variant="ghost"
                  iconOnly
                  ariaLabel={`Remove reference ${ref.title}`}
                  onClick={() => props.onRemove(ref.id)}
                >
                  <X class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />
                </Button>
              </div>
            )}
          </For>
        </div>
      </section>
    </Show>
  );
}
