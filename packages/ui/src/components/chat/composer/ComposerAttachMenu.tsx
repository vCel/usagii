import type { JSX } from '@solidjs/web';
import type { ThreadListItem } from '@usagii/shared';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import { CirclePlus, File, GitPullRequest, Info, MessageSquare } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';

export interface ComposerAttachMenuProps {
  readonly otherSessions: readonly ThreadListItem[];
  readonly hasGitRepo: boolean;
  readonly activeRepoBranch: string;
  readonly onAttachFileClick: () => void | Promise<void>;
  readonly onAttachSession: (item: ThreadListItem) => void;
  readonly onAttachPr: () => void;
}

/** Leading `+` composer menu for attaching files, referencing sessions, or linking PRs. */
export function ComposerAttachMenu(props: ComposerAttachMenuProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const [sessionListOpen, setSessionListOpen] = createSignal(false);
  const menuId = createUniqueId();
  let anchor: HTMLButtonElement | undefined;

  const closeAll = (): void => {
    setOpen(false);
    setSessionListOpen(false);
  };

  return (
    <div class="ura-chat-composer-attach ura-cmp-anchor">
      <button
        ref={anchor}
        type="button"
        class="ura-cmp-pill ura-icon-pressable"
        aria-label={t('chat.composer.attachMenu')}
        title={t('chat.composer.attachMenu')}
        aria-haspopup="menu"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={open() ? menuId : undefined}
        onClick={() => {
          const next = !open();
          setOpen(next);
          if (!next) setSessionListOpen(false);
        }}
      >
        <CirclePlus class="ura-cmp-trigger-icon" aria-hidden="true" />
      </button>
      <ComposerPopover
        id={menuId}
        role="menu"
        label={t('chat.composer.attachMenu')}
        class="ura-cmp-menu"
        open={open()}
        onClose={closeAll}
        align="start"
        anchor={() => anchor}
      >
        <div class="ura-cmp-section" aria-hidden="true">
          {t('chat.composer.addSection.context')}
        </div>
        <button
          type="button"
          role="menuitem"
          class="ura-cmp-option ura-cmp-row-in"
          style={{ '--i': 0 }}
          onClick={() => {
            closeAll();
            void props.onAttachFileClick();
          }}
        >
          <File class="ura-cmp-option-icon" aria-hidden="true" />
          <span class="ura-cmp-option-label">{t('chat.composer.attachFile')}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="ura-cmp-option ura-cmp-row-in"
          style={{ '--i': 1 }}
          aria-disabled={props.otherSessions.length === 0 ? 'true' : undefined}
          onClick={() => {
            if (props.otherSessions.length === 0) return;
            setSessionListOpen((prev) => !prev);
          }}
        >
          <MessageSquare class="ura-cmp-option-icon" aria-hidden="true" />
          <span class="ura-cmp-option-label">{t('chat.composer.attachSession')}</span>
          <Show when={props.otherSessions.length === 0}>
            <span class="ura-cmp-option-hint">{t('chat.composer.noOtherSessions')}</span>
          </Show>
        </button>
        <Show when={sessionListOpen() && props.otherSessions.length > 0}>
          <div class="ura-cmp-session-sublist">
            <For each={props.otherSessions.slice(0, 6)}>
              {(item) => (
                <button
                  type="button"
                  role="menuitem"
                  class="ura-cmp-option ura-cmp-option-sub"
                  onClick={() => {
                    props.onAttachSession(item);
                    closeAll();
                  }}
                >
                  <MessageSquare class="ura-cmp-option-icon" aria-hidden="true" />
                  <span class="ura-cmp-option-label truncate">{item.title}</span>
                </button>
              )}
            </For>
          </div>
        </Show>

        <div class="ura-cmp-section ura-cmp-section-gap" aria-hidden="true">
          {t('chat.composer.addSection.git')}
        </div>
        <button
          type="button"
          role="menuitem"
          class="ura-cmp-option ura-cmp-row-in"
          style={{ '--i': 2 }}
          aria-disabled={!props.hasGitRepo ? 'true' : undefined}
          onClick={() => {
            if (!props.hasGitRepo) return;
            props.onAttachPr();
            setOpen(false);
          }}
        >
          <GitPullRequest class="ura-cmp-option-icon" aria-hidden="true" />
          <span class="ura-cmp-option-label">{t('chat.composer.attachPr')}</span>
          <span class="ura-cmp-option-hint">
            {props.hasGitRepo ? props.activeRepoBranch : t('chat.composer.noRepo')}
          </span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="ura-cmp-option ura-cmp-row-in"
          style={{ '--i': 3 }}
          aria-disabled="true"
        >
          <Info class="ura-cmp-option-icon" aria-hidden="true" />
          <span class="ura-cmp-option-label">{t('chat.composer.attachIssue')}</span>
          <span class="ura-cmp-option-hint">{t('chat.composer.noIssues')}</span>
        </button>
      </ComposerPopover>
    </div>
  );
}
