import type { JSX } from '@solidjs/web';
import type { QueuedFollowUpItem } from '@usagii/shared';
import { createMemo, For, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { PillButton } from '../../primitives/controls/PillButton';
import { ArrowUp, CornerDownLeft, PencilLine, Trash2 } from '../../primitives/icon';

export interface QueuedFollowUpStripProps {
  readonly items: readonly QueuedFollowUpItem[];
  readonly running: boolean;
  readonly onPromoteToSteer: (id: string) => void | Promise<void>;
  readonly onEdit?: (item: QueuedFollowUpItem) => void | Promise<void>;
  readonly onCancel: (id: string) => void | Promise<void>;
}

/**
 * @primitive QueuedFollowUpStrip
 * @invariants
 * - Renders ONLY queued follow-up items (`mode === 'queue' && status === 'queued'`); pending steer items render inline in `<Timeline />` and consumed/cancelled items are hidden.
 * - Uses only `usagii` primitives (`<PillButton />`, Hugeicons `<Icon />`) and semantic `--ura-*` tokens (`12px` flat `--ura-bg-elevated` container with no `backdrop-filter` — glass is primitive-only — flat `8px` hover rows, `9999px` icon pills, `--ura-ease-expo-out` entrance).
 * - The `aria-live="polite"` region stays mounted while the strip content comes and goes, so the first queued item is announced (a live region inserted together with its content is often missed).
 * - Exposes uniform `w-3 h-3` icon-only actions (`ArrowUp` promote when running, `PencilLine` edit, `Trash2` delete) with tooltips and zero badge clutter.
 * @consumers `ChatWorkspace`, `packages/ui/test/queued-followup-strip.test.tsx`
 */
export function QueuedFollowUpStrip(props: QueuedFollowUpStripProps): JSX.Element {
  const t = usePrimitiveTranslate();

  const queuedItems = createMemo(() =>
    props.items.filter((item) => item.mode === 'queue' && item.status === 'queued'),
  );

  return (
    // A real box, not `display: contents`: some Chromium/WebView2 accessibility trees drop
    // announcements from a `contents` live region when its children mount/unmount.
    <div aria-live="polite" data-queued-followup-live="true">
      <Show when={queuedItems().length > 0}>
        <section
          class="ura-queued-followup-strip"
          aria-label={t('chat.queue.groupLabel')}
          data-queued-followup-strip="true"
        >
          <For each={queuedItems()}>
            {(item) => (
              <div class="ura-queued-followup-row" data-queue-item-id={item.id}>
                <CornerDownLeft class="w-3 h-3 shrink-0 text-fg-muted" aria-hidden="true" />
                <span class="ura-queued-followup-prompt">{item.prompt}</span>
                <div class="inline-flex items-center gap-1 shrink-0">
                  <Show when={props.running}>
                    <PillButton
                      variant="ghost"
                      size="xs"
                      iconOnly
                      ariaLabel={t('chat.queue.promoteToSteer')}
                      title={t('chat.queue.promoteToSteer')}
                      onClick={() => {
                        void props.onPromoteToSteer(item.id);
                      }}
                    >
                      <ArrowUp class="w-3 h-3" aria-hidden="true" />
                    </PillButton>
                  </Show>
                  <Show when={props.onEdit}>
                    <PillButton
                      variant="ghost"
                      size="xs"
                      iconOnly
                      ariaLabel={t('chat.queue.edit')}
                      title={t('chat.queue.edit')}
                      onClick={() => {
                        void props.onEdit?.(item);
                      }}
                    >
                      <PencilLine class="w-3 h-3" aria-hidden="true" />
                    </PillButton>
                  </Show>
                  <PillButton
                    variant="ghost"
                    size="xs"
                    iconOnly
                    ariaLabel={t('chat.queue.delete')}
                    title={t('chat.queue.delete')}
                    onClick={() => {
                      void props.onCancel(item.id);
                    }}
                  >
                    <Trash2 class="w-3 h-3" aria-hidden="true" />
                  </PillButton>
                </div>
              </div>
            )}
          </For>
        </section>
      </Show>
    </div>
  );
}
