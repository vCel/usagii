import { parseUserTurnEnvelope, type QueuedFollowUpItem } from '@usagii/shared';
import { For, type JSX, Show } from 'solid-js';
import { PillButton } from '../../../primitives/controls/PillButton';
import { PencilLine, Trash2 } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';

export interface PendingSteersListProps {
  readonly steers: readonly QueuedFollowUpItem[];
  readonly onEditSteer?: (item: QueuedFollowUpItem) => void | Promise<void>;
  readonly onCancelSteer?: (itemId: string) => void | Promise<void>;
}

/** Queued steer messages rendered in normal flow below the virtualized turn track. */
export function PendingSteersList(props: PendingSteersListProps): JSX.Element {
  const t = usePrimitiveTranslate();

  return (
    <Show when={props.steers.length > 0}>
      <div class="flex flex-col gap-3 pt-2" data-pending-steers="true">
        <For each={props.steers}>
          {(steer) => (
            <div class="ura-user-steer-wrap" data-pending-steer-id={steer.id}>
              <div class="ura-chat-user-bubble ura-user-bubble-steer">
                <span class="ura-chat-user-text">{parseUserTurnEnvelope(steer.prompt).prompt}</span>
              </div>
              <div class="ura-steer-meta-row">
                <span>{t('chat.steer.pendingNote')}</span>
                <Show when={props.onEditSteer}>
                  <PillButton
                    variant="ghost"
                    size="xs"
                    iconOnly
                    ariaLabel={t('chat.queue.edit')}
                    title={t('chat.queue.edit')}
                    onClick={() => {
                      void props.onEditSteer?.(steer);
                    }}
                  >
                    <PencilLine class="w-3 h-3" aria-hidden="true" />
                  </PillButton>
                </Show>
                <Show when={props.onCancelSteer}>
                  <PillButton
                    variant="ghost"
                    size="xs"
                    iconOnly
                    ariaLabel={t('chat.queue.delete')}
                    title={t('chat.queue.delete')}
                    onClick={() => {
                      void props.onCancelSteer?.(steer.id);
                    }}
                  >
                    <Trash2 class="w-3 h-3" aria-hidden="true" />
                  </PillButton>
                </Show>
              </div>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}
