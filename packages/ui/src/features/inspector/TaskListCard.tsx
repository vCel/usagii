import type { JSX } from '@solidjs/web';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { ChatSession } from '../../lib/chat-session';
import { SectionCard } from '../../primitives/display';
import { InlineBlockHost } from '../../primitives/inline-block/InlineBlockHost';
import { inlineBlockRegistry } from '../../registries/inlineBlockRegistry';
import {
  type ChecklistBlockPayload,
  ensureDefaultChatInlineBlocks,
} from '../chat/ChatInlineBlocks';

export interface TaskListCardProps {
  readonly session: ChatSession;
}

/** Inspector card rendering the thread's plan + checklist inside the shared {@link SectionCard}. */
export function TaskListCard(props: TaskListCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  ensureDefaultChatInlineBlocks(inlineBlockRegistry);

  const latestPlan = () => props.session.activeThread()?.turns.at(-1)?.plan ?? [];
  const checklistItems = () => props.session.checklistItems();

  const taskDoneCount = (): number =>
    latestPlan().filter((entry) => entry.status === 'completed').length +
    checklistItems().filter((item) => item.checked).length;

  const taskTotalCount = (): number => latestPlan().length + checklistItems().length;
  const taskHasContent = (): boolean => taskTotalCount() > 0 || props.session.checklistStale();

  return (
    <SectionCard
      ariaLabel={t('chat.inspector.taskListHeading')}
      title={t('chat.inspector.taskListHeading')}
      idle={!taskHasContent()}
      trailing={
        <span class="font-code ura-ctx-count">
          {t('chat.inspector.taskProgress', {
            done: String(taskHasContent() ? taskDoneCount() : 0),
            total: String(taskHasContent() ? taskTotalCount() : 0),
          })}
        </span>
      }
    >
      <InlineBlockHost<ChecklistBlockPayload>
        id="inspector-task-checklist"
        kind="checklist"
        registry={inlineBlockRegistry}
        payload={{
          plan: latestPlan(),
          items: checklistItems(),
          stale: props.session.checklistStale(),
          embedded: true,
          onToggle: (itemId, revision, nextChecked) => {
            void props.session.toggleChecklistItem(itemId, revision, nextChecked);
          },
          onRefresh: () => {
            void props.session.refreshChecklist();
          },
        }}
      />
    </SectionCard>
  );
}
