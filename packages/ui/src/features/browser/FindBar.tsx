import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show } from 'solid-js';
import {
  UNIVERSAL_BARE_INPUT_CLASS,
  UNIVERSAL_PILL_FIELD_CLASS,
} from '../../components/primitives/shared';
import type { createPreviewTabSession } from '../../lib/preview-tab-session';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { UnstyledInput } from '../../primitives/controls/UnstyledInput';

type PreviewTabSession = ReturnType<typeof createPreviewTabSession>;

export interface BrowserFindLabels {
  readonly find: string;
  readonly next: string;
  readonly previous: string;
  readonly close: string;
  readonly matchCase: string;
  readonly unavailable: string;
}

/** Searches the active preview tab without moving focus into the preview. */
export function FindBar(props: {
  readonly session: PreviewTabSession;
  readonly labels: BrowserFindLabels;
  readonly open: boolean;
  readonly onClose: () => void;
}): JSX.Element {
  const [text, setText] = createSignal('');
  const [matchCase, setMatchCase] = createSignal(false);
  const unavailable = () => props.session.errorCode() === 'find_unsupported';
  let inputEl: HTMLInputElement | undefined;

  createEffect(
    () => props.open,
    (open) => {
      if (open) inputEl?.focus();
    },
  );

  function find(backwards = false): void {
    const tabId = props.session.activeTabId();
    if (!tabId || unavailable()) return;
    void props.session.find(
      text(),
      backwards ? { matchCase: matchCase(), backwards: true } : { matchCase: matchCase() },
      tabId,
    );
  }

  function handleEscape(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    }
  }

  return (
    <Show when={props.open}>
      <div class="flex min-w-0 flex-wrap items-center gap-1 ura-divider-b bg-bg-surface px-2 py-1 font-ui">
        <div class={`flex-1 ${UNIVERSAL_PILL_FIELD_CLASS} border-border-subtle`}>
          <UnstyledInput
            ref={(el) => {
              inputEl = el;
            }}
            type="search"
            aria-label={props.labels.find}
            placeholder={props.labels.find}
            class={`h-8 ${UNIVERSAL_BARE_INPUT_CLASS}`}
            value={text()}
            onInput={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                find(event.shiftKey);
              } else {
                handleEscape(event);
              }
            }}
          />
        </div>
        <UnstyledButton
          type="button"
          variant="compact-action"
          disabled={unavailable()}
          onClick={() => find(true)}
          onKeyDown={handleEscape}
        >
          {props.labels.previous}
        </UnstyledButton>
        <UnstyledButton
          type="button"
          variant="compact-action"
          disabled={unavailable()}
          onClick={() => find()}
          onKeyDown={handleEscape}
        >
          {props.labels.next}
        </UnstyledButton>
        <UnstyledButton
          type="button"
          variant="compact-action"
          classList={{ 'bg-element-fill-selected': matchCase() }}
          aria-pressed={matchCase() ? 'true' : 'false'}
          onClick={() => setMatchCase((current) => !current)}
          onKeyDown={handleEscape}
        >
          {props.labels.matchCase}
        </UnstyledButton>
        <UnstyledButton
          type="button"
          variant="compact-action"
          onClick={() => props.onClose()}
          onKeyDown={handleEscape}
        >
          {props.labels.close}
        </UnstyledButton>
        <Show when={unavailable()}>
          <output class="w-full text-caption text-fg-muted">{props.labels.unavailable}</output>
        </Show>
      </div>
    </Show>
  );
}
