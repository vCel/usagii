import type { JSX } from '@solidjs/web';
import { createSignal, For, Show } from 'solid-js';
import type { ChatSession } from '../../lib/chat-session';
import { Button, Input, Sheet } from '../primitives';
import { usePrimitiveTranslate } from '../primitives/shared';

export interface SideChatDrawerProps {
  readonly session: ChatSession;
  readonly embedded?: boolean;
}

export function SideChatDrawer(props: SideChatDrawerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [question, setQuestion] = createSignal('');

  const handleAsk = (): void => {
    const val = question().trim();
    if (!val) return;
    props.session.askSideChat(val);
    setQuestion('');
  };

  const renderActions = (): JSX.Element => (
    <div class="flex flex-wrap items-center gap-2">
      <Show when={!props.embedded}>
        <Button variant="ghost" onClick={props.session.hideSideChat}>
          {t('chat.sideChat.hide')}
        </Button>
      </Show>
      <Button variant="destructive" onClick={props.session.discardSideChat}>
        {t('chat.sideChat.discard')}
      </Button>
      <Button
        variant="primary"
        onClick={() => {
          void props.session.promoteSideChat();
        }}
      >
        {t('chat.sideChat.promote')}
      </Button>
    </div>
  );

  const renderBody = (): JSX.Element => (
    <div class="flex flex-col gap-3">
      <Show when={props.session.sideChat().anchor}>
        {(anchor) => (
          <blockquote class="m-0 rounded-panel border border-solid border-border-subtle bg-bg-subtle p-3 text-caption text-fg-secondary">
            {anchor().text}
          </blockquote>
        )}
      </Show>

      <div class="flex flex-col gap-2">
        <For each={props.session.sideChat().entries}>
          {(entry) => (
            <div class="rounded-panel border border-solid border-border-subtle bg-bg-elevated p-2 text-body text-fg-primary">
              {entry.text}
            </div>
          )}
        </For>
      </div>

      <div class="flex items-end gap-2">
        <div class="flex-1">
          <Input
            id="side-chat-input"
            label={t('chat.sideChat.title')}
            placeholder={t('chat.sideChat.placeholder')}
            value={question()}
            onInput={setQuestion}
          />
        </div>
        <Button variant="secondary" onClick={handleAsk}>
          {t('chat.sideChat.send')}
        </Button>
      </div>
    </div>
  );

  return (
    <Show
      when={props.embedded}
      fallback={
        <Sheet
          id="chat-side-chat"
          open={props.session.sideChat().open}
          title={t('chat.sideChat.title')}
          description={t('chat.sideChat.description')}
          onClose={props.session.hideSideChat}
          actions={renderActions()}
        >
          {renderBody()}
        </Sheet>
      }
    >
      <section
        aria-label={t('chat.sideChat.title')}
        class="h-full flex flex-col gap-3 p-4 overflow-y-auto scrollbar-ura bg-bg-surface"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p class="m-0 text-caption text-fg-secondary">{t('chat.sideChat.description')}</p>
          {renderActions()}
        </div>
        {renderBody()}
      </section>
    </Show>
  );
}
