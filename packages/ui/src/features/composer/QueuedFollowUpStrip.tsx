import { parseUserTurnEnvelope, type QueuedFollowUpItem } from '@usagii/shared';
import { createMemo, createSignal, For, type JSX, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { PillButton } from '../../primitives/controls/PillButton';
import { ArrowUp, ChevronDown, CornerDownLeft, PencilLine, Trash2 } from '../../primitives/icon';

/** Display text of a queued prompt: the user's words without the composer envelope blocks. */
export function queuedPromptDisplay(prompt: string): string {
  return parseUserTurnEnvelope(prompt).prompt;
}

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
 * - Exposes uniform `w-3 h-3` icon-only actions (`ArrowUp` one-click Promote to Steer when running, `PencilLine` edit, `Trash2` cancel) with tooltips and zero badge clutter.
 * - Dismissible: a `ChevronDown` pill collapses the strip to a one-line `N queued` summary (items stay queued and still auto-dispatch FIFO); it re-expands on click.
 * - Shows the user's words only: composer envelope blocks (`<attached_context>` …) are stripped from the displayed prompt.
 * @consumers `ChatWorkspace` (docked directly above `<Composer />`), `packages/ui/test/queued-followup-strip.test.tsx`, `packages/ui/test/composer-triggers.test.tsx`
 */
export function QueuedFollowUpStrip(props: QueuedFollowUpStripProps): JSX.Element {
  const t = usePrimitiveTranslate();

  const queuedItems = createMemo(() =>
    props.items.filter((item) => item.mode === 'queue' && item.status === 'queued'),
  );
  const [collapsed, setCollapsed] = createSignal(false);

  return (
    // A real box, not `display: contents`: some Chromium/WebView2 accessibility trees drop
    // announcements from a `contents` live region when its children mount/unmount.
    <div aria-live="polite" data-queued-followup-live="true">
      <Show when={queuedItems().length > 0}>
        <section
          class="ura-queued-followup-strip"
          aria-label={t('chat.queue.groupLabel')}
          data-queued-followup-strip="true"
          data-collapsed={collapsed() ? 'true' : undefined}
        >
          <div class="ura-queued-followup-summary">
            <CornerDownLeft class="w-3 h-3 shrink-0" aria-hidden="true" />
            <span class="flex-1 min-w-0 truncate">
              {t('chat.queue.count', { count: queuedItems().length })}
            </span>
            <PillButton
              variant="ghost"
              size="xs"
              iconOnly
              ariaExpanded={!collapsed()}
              ariaLabel={
                collapsed()
                  ? t('chat.queue.expand', { count: queuedItems().length })
                  : t('chat.queue.collapse')
              }
              title={
                collapsed()
                  ? t('chat.queue.expand', { count: queuedItems().length })
                  : t('chat.queue.collapse')
              }
              onClick={() => setCollapsed((v) => !v)}
            >
              <ChevronDown class="w-3 h-3 ura-chevron" aria-hidden="true" />
            </PillButton>
          </div>
          <For each={collapsed() ? [] : queuedItems()}>
            {(item) => (
              <div class="ura-queued-followup-row" data-queue-item-id={item.id}>
                <CornerDownLeft class="w-3 h-3 shrink-0 text-fg-muted" aria-hidden="true" />
                <span class="ura-queued-followup-prompt">{queuedPromptDisplay(item.prompt)}</span>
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
