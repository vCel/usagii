import type { JSX } from '@solidjs/web';
import { createMemo, For, onCleanup, Show } from 'solid-js';
import { SpinnerIcon } from '../../components/primitives/shared';
import { browserTabTitle } from '../../lib/browser-tab-title';
import { cn } from '../../lib/cn';
import type { createPreviewTabSession } from '../../lib/preview-tab-session';
import { MiddleTruncate } from '../../primitives/controls/MiddleTruncate';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { Globe, Plus, X } from '../../primitives/icon';
import { createFlipList } from '../../primitives/motion';

type PreviewTabSession = ReturnType<typeof createPreviewTabSession>;

export interface BrowserTabStripLabels {
  readonly tabList: string;
  readonly newTab: string;
  readonly closeTab: (title: string) => string;
  readonly loading: string;
  readonly untitled: string;
}

/** Renders the tab session with manual keyboard activation. */
export function BrowserTabStrip(props: {
  readonly session: PreviewTabSession;
  readonly labels: BrowserTabStripLabels;
  readonly embedded?: boolean;
  readonly hideNewTabButton?: boolean;
}): JSX.Element {
  const flipRef = createFlipList();
  const tabIds = createMemo(() => props.session.tabs().map((tab) => tab.tabId));
  const tabButtons = new Map<string, HTMLButtonElement>();

  function activate(tabId: string): void {
    if (tabId !== props.session.activeTabId()) {
      void props.session.switchTab(tabId);
    }
  }

  function handleKeyDown(event: KeyboardEvent, tabId: string, index: number): void {
    const ids = tabIds();
    let next: number;
    switch (event.key) {
      case 'ArrowLeft':
        next = (index + ids.length - 1) % ids.length;
        break;
      case 'ArrowRight':
        next = (index + 1) % ids.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = ids.length - 1;
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        activate(tabId);
        return;
      default:
        return;
    }

    event.preventDefault();
    const nextId = ids[next];
    if (nextId !== undefined) tabButtons.get(nextId)?.focus();
  }

  return (
    <div
      class={
        props.embedded
          ? 'ura-browser-tab-strip flex min-w-0 h-full flex-1 items-stretch gap-1 font-ui select-none'
          : // TODO(primitives): this standalone (non-embedded) strip is a feature-owned tab strip, which
            // AGENTS.md rule 2 forbids; migrate it to <PaneTabBar /> and keep only the embedded variant here.
            'ura-browser-tab-strip ura-pane-tab-bar flex min-w-0 items-center gap-1 ura-divider-b bg-bg-subtle pl-1 pr-1.5 font-ui select-none'
      }
    >
      {/* Not flex-1: the list hugs its tabs so the new-tab button sits right after the last one,
          and only shrinks (and scrolls) once the row is full, pinning the button at the edge. */}
      <div
        ref={flipRef}
        role="tablist"
        aria-label={props.labels.tabList}
        class="relative flex min-w-0 h-full shrink items-end overflow-x-auto scrollbar-none"
      >
        <For each={tabIds()}>
          {(tabId, index) => {
            const tab = createMemo(() => props.session.tabs()[index()]);
            const selected = () => props.session.activeTabId() === tabId;
            const title = () => browserTabTitle(tab(), props.labels.untitled);
            onCleanup(() => tabButtons.delete(tabId));

            return (
              <div
                data-flip-item
                data-active={selected() ? 'true' : 'false'}
                role="presentation"
                class={cn(
                  'ura-strip-tab flex min-w-control-height max-w-sidebar shrink-0 items-center',
                  {
                    'text-fg-primary': selected(),
                    'text-fg-secondary hover:text-fg-primary': !selected(),
                  },
                )}
                onAuxClick={(event) => {
                  if (event.button !== 1) return;
                  event.preventDefault();
                  void props.session.closeTab(tabId);
                }}
              >
                <UnstyledButton
                  ref={(button) => {
                    tabButtons.set(tabId, button);
                  }}
                  id={tabId}
                  type="button"
                  role="tab"
                  aria-selected={selected() ? 'true' : 'false'}
                  aria-label={title()}
                  tabindex={selected() ? 0 : -1}
                  variant="strip-tab"
                  onClick={() => activate(tabId)}
                  onKeyDown={(event) => handleKeyDown(event, tabId, index())}
                >
                  <span aria-hidden="true" class="ura-tab-icon-slot">
                    <Show
                      when={tab()?.faviconUrl}
                      fallback={<Globe class="size-3 shrink-0 stroke-icon text-fg-muted" />}
                    >
                      {(url) => <img src={url()} alt="" class="size-4 shrink-0 object-contain" />}
                    </Show>
                  </span>
                  <MiddleTruncate text={title()} title={title()} class="min-w-0 flex-1" />
                  <Show when={tab()?.loading}>
                    <output aria-label={props.labels.loading} class="inline-flex shrink-0">
                      <SpinnerIcon />
                    </output>
                  </Show>
                </UnstyledButton>
                <UnstyledButton
                  type="button"
                  aria-label={props.labels.closeTab(title())}
                  variant="strip-tab-close"
                  onClick={(event) => {
                    event.stopPropagation();
                    void props.session.closeTab(tabId);
                  }}
                >
                  <X aria-hidden="true" class="size-3 shrink-0 stroke-icon" />
                </UnstyledButton>
              </div>
            );
          }}
        </For>
      </div>
      <Show when={!props.hideNewTabButton}>
        <UnstyledButton
          type="button"
          aria-label={props.labels.newTab}
          title={props.labels.newTab}
          variant="pane-bar-icon"
          onClick={() => void props.session.openTab()}
        >
          <Plus aria-hidden="true" class="size-4 shrink-0 stroke-icon" />
        </UnstyledButton>
      </Show>
      <Show when={!props.embedded}>
        <div class="flex-1 self-stretch min-w-0" />
      </Show>
    </div>
  );
}
