import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, flush, Show } from 'solid-js';
import {
  clampFloatingPopover,
  createPrimitiveId,
  POPOVER_SURFACE_CLASS,
  UNIVERSAL_PILL_FIELD_CLASS,
} from '../../components/primitives/shared';
import { cn } from '../../lib/cn';
import {
  parseAddressInput,
  securityIndicator,
  shouldOpenExternal,
} from '../../lib/preview-address-bar';
import type { createPreviewHistory, PreviewHistoryEntry } from '../../lib/preview-history';
import type { createPreviewTabSession } from '../../lib/preview-tab-session';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { UnstyledInput } from '../../primitives/controls/UnstyledInput';
import { ArrowLeft, ArrowRight, Lock, LockOpen, RotateCw, X } from '../../primitives/icon';
import {
  registerPopoverOverlayElement,
  setPopoverOverlayActive,
} from '../../primitives/modal/modal-overlay-bridge';
import { PopoverPortal } from '../../primitives/overlay/PopoverPortal';
import { LoadingBar } from './LoadingBar';

type PreviewTabSession = ReturnType<typeof createPreviewTabSession>;
type PreviewHistory = ReturnType<typeof createPreviewHistory>;

export interface BrowserToolbarLabels {
  readonly back: string;
  readonly forward: string;
  readonly reload: string;
  readonly stop: string;
  readonly hardReload: string;
  readonly address: string;
  readonly openExternal: string;
  readonly secure: string;
  readonly insecure: string;
  readonly suggestions: string;
  readonly removeSuggestion: (title: string) => string;
}

const icon = 'size-4 shrink-0 stroke-icon';

/** Renders navigation and address controls for the active preview tab. */
export function BrowserToolbar(props: {
  readonly session: PreviewTabSession;
  readonly history: PreviewHistory;
  readonly labels: BrowserToolbarLabels;
  readonly searchEngine?: string;
  readonly trailing?: JSX.Element;
}): JSX.Element {
  const tab = createMemo(() => props.session.activeTab());
  const tabId = () => tab()?.tabId;
  const url = () => tab()?.url ?? '';
  const security = createMemo(() => securityIndicator(url()));
  const loading = () => Boolean(tab()?.loading);
  const suggestionsId = createPrimitiveId('address-suggestions');
  const menuId = createPrimitiveId('reload-menu');
  const [draft, setDraft] = createSignal<string>();
  const [invalid, setInvalid] = createSignal(false);
  const [suggestions, setSuggestions] = createSignal<readonly PreviewHistoryEntry[]>([]);
  const [selected, setSelected] = createSignal(-1);
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [reloadMenuEl, setReloadMenuEl] = createSignal<HTMLDivElement>();
  const [suggestionsEl, setSuggestionsEl] = createSignal<HTMLDivElement>();
  const visits = new Map<string, PreviewHistoryEntry>();
  let input: HTMLInputElement | undefined;
  let addressFieldEl: HTMLDivElement | undefined;
  let reloadButton: HTMLButtonElement | undefined;
  let hardReloadButton: HTMLButtonElement | undefined;
  let composing = false;

  const address = () => draft() ?? url();
  const hasSuggestions = () => suggestions().length > 0;
  const optionId = (index: number) => `${suggestionsId}-${index}`;

  function closeSuggestions(): void {
    setSuggestions([]);
    setSelected(-1);
  }

  createEffect(tabId, () => {
    setDraft(undefined);
    setInvalid(false);
    closeSuggestions();
    setMenuOpen(false);
  });

  createEffect(
    () => ({ active: menuOpen() && !loading(), menu: reloadMenuEl() }),
    ({ active: activeMenu, menu }) => {
      if (!activeMenu) {
        setReloadMenuEl(undefined);
        return;
      }
      if (!menu) return;
      setPopoverOverlayActive(true);
      const unreg = registerPopoverOverlayElement(menu);
      const onBlur = (): void => {
        setMenuOpen(false);
      };
      window.addEventListener('blur', onBlur);
      return () => {
        window.removeEventListener('blur', onBlur);
        unreg();
        setPopoverOverlayActive(false);
      };
    },
  );

  createEffect(
    () => ({ has: hasSuggestions(), list: suggestionsEl() }),
    ({ has, list }) => {
      if (!has) {
        setSuggestionsEl(undefined);
        return;
      }
      if (!list) return;
      setPopoverOverlayActive(true);
      const unreg = registerPopoverOverlayElement(list);
      const onBlur = (): void => closeSuggestions();
      window.addEventListener('blur', onBlur);
      return () => {
        window.removeEventListener('blur', onBlur);
        unreg();
        setPopoverOverlayActive(false);
      };
    },
  );

  createEffect(props.session.tabs, (tabs) => {
    const activeIds = new Set(tabs.map((entry) => entry.tabId));
    for (const id of visits.keys()) {
      if (!activeIds.has(id)) visits.delete(id);
    }
    for (const entry of tabs) {
      const previous = visits.get(entry.tabId);
      if (previous?.url === entry.url && previous.title === entry.title) continue;
      const visit = {
        url: entry.url,
        title: entry.title,
        visitedAt: previous?.url === entry.url ? previous.visitedAt : Date.now(),
      };
      visits.set(entry.tabId, visit);
      props.history.record(visit);
    }
  });

  function navigate(target: string): void {
    closeSuggestions();
    setInvalid(false);
    setDraft(undefined);
    void props.session.navigate(target, tabId());
  }

  function openExternal(): void {
    if (security() !== 'none') void props.session.openExternal(url());
  }

  function handleAddressKey(event: KeyboardEvent): void {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && hasSuggestions()) {
      event.preventDefault();
      event.stopPropagation();
      closeSuggestions();
      return;
    }
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && hasSuggestions()) {
      event.preventDefault();
      setSelected(props.history.moveSelection(event.key === 'ArrowDown' ? 1 : -1));
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (shouldOpenExternal(event)) {
      openExternal();
      return;
    }
    const suggestion = suggestions()[selected()];
    if (suggestion) {
      navigate(suggestion.url);
      return;
    }
    const target = parseAddressInput(address(), { searchEngine: props.searchEngine });
    if (target.kind === 'invalid') {
      setInvalid(true);
      closeSuggestions();
      return;
    }
    navigate(target.url);
  }

  function openReloadMenu(event: Event): void {
    event.preventDefault();
    if (!tab() || loading()) return;
    flush(() => setMenuOpen(true));
    hardReloadButton?.focus();
  }

  return (
    <div class="min-w-0 shrink-0">
      <div class="ura-browser-toolbar flex min-w-0 items-center gap-1 ura-divider-b bg-bg-surface px-2 font-ui">
        <UnstyledButton
          type="button"
          aria-label={props.labels.back}
          title={props.labels.back}
          variant="toolbar-icon"
          disabled={!tab()?.canGoBack}
          onClick={() => void props.session.back(tabId())}
        >
          <ArrowLeft aria-hidden="true" class={icon} />
        </UnstyledButton>
        <UnstyledButton
          type="button"
          aria-label={props.labels.forward}
          title={props.labels.forward}
          variant="toolbar-icon"
          disabled={!tab()?.canGoForward}
          onClick={() => void props.session.forward(tabId())}
        >
          <ArrowRight aria-hidden="true" class={icon} />
        </UnstyledButton>
        <div
          class="relative shrink-0"
          onFocusOut={(event) => {
            const next = event.relatedTarget;
            if (
              !(next instanceof Node) ||
              (!event.currentTarget.contains(next) && !reloadMenuEl()?.contains(next))
            ) {
              setMenuOpen(false);
            }
          }}
        >
          <UnstyledButton
            ref={(element) => {
              reloadButton = element;
            }}
            type="button"
            aria-label={loading() ? props.labels.stop : props.labels.reload}
            title={loading() ? props.labels.stop : props.labels.reload}
            aria-haspopup={loading() ? undefined : 'menu'}
            aria-expanded={loading() ? undefined : menuOpen() ? 'true' : 'false'}
            aria-controls={menuOpen() && !loading() ? menuId : undefined}
            variant="toolbar-icon"
            disabled={!tab()}
            onClick={() => {
              setMenuOpen(false);
              if (loading()) void props.session.stop(tabId());
              else void props.session.reload(tabId());
            }}
            onContextMenu={openReloadMenu}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') openReloadMenu(event);
            }}
          >
            <Show when={loading()} fallback={<RotateCw aria-hidden="true" class={icon} />}>
              <X aria-hidden="true" class={icon} />
            </Show>
          </UnstyledButton>
          <PopoverPortal
            open={menuOpen() && !loading()}
            anchorEl={() => reloadButton}
            panelEl={reloadMenuEl}
            placement="down"
            align="start"
            matchAnchorWidth
          >
            <div
              ref={(el) => {
                setReloadMenuEl(el);
                clampFloatingPopover(el);
              }}
              id={menuId}
              role="menu"
              aria-label={props.labels.reload}
              class={`ura-popover-portal-surface whitespace-nowrap ${POPOVER_SURFACE_CLASS}`}
            >
              <UnstyledButton
                ref={(element) => {
                  hardReloadButton = element;
                }}
                type="button"
                role="menuitem"
                variant="popover-item"
                onClick={() => {
                  reloadButton?.focus();
                  setMenuOpen(false);
                  void props.session.hardReload(tabId());
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') return;
                  event.preventDefault();
                  event.stopPropagation();
                  reloadButton?.focus();
                  setMenuOpen(false);
                }}
              >
                {props.labels.hardReload}
              </UnstyledButton>
            </div>
          </PopoverPortal>
        </div>
        <div
          class="relative min-w-0 flex-1"
          onFocusOut={(event) => {
            const next = event.relatedTarget;
            if (
              !(next instanceof Node) ||
              (!event.currentTarget.contains(next) && !suggestionsEl()?.contains(next))
            ) {
              closeSuggestions();
            }
          }}
        >
          <div
            ref={(el) => {
              addressFieldEl = el;
            }}
            class={cn(UNIVERSAL_PILL_FIELD_CLASS, {
              'border-border-subtle': !invalid(),
              'border-safety-error-border': invalid(),
            })}
          >
            <Show when={security() !== 'none'}>
              <span
                role="img"
                aria-label={security() === 'secure' ? props.labels.secure : props.labels.insecure}
                title={security() === 'secure' ? props.labels.secure : props.labels.insecure}
                class="inline-flex shrink-0 text-fg-secondary"
              >
                <Show
                  when={security() === 'secure'}
                  fallback={<LockOpen aria-hidden="true" class="size-3 shrink-0 stroke-icon" />}
                >
                  <Lock aria-hidden="true" class="size-3 shrink-0 stroke-icon" />
                </Show>
              </span>
            </Show>
            <UnstyledInput
              ref={(element) => {
                input = element;
              }}
              type="text"
              role="combobox"
              aria-label={props.labels.address}
              aria-autocomplete="list"
              aria-expanded={hasSuggestions() ? 'true' : 'false'}
              aria-controls={hasSuggestions() ? suggestionsId : undefined}
              aria-activedescendant={selected() >= 0 ? optionId(selected()) : undefined}
              aria-invalid={invalid() ? 'true' : undefined}
              autocomplete="off"
              spellcheck="false"
              variant="bare-inline"
              value={address()}
              onFocus={(event) => event.currentTarget.select()}
              onCompositionStart={() => {
                composing = true;
              }}
              onCompositionEnd={() => {
                composing = false;
              }}
              onInput={(event) => {
                const text = event.currentTarget.value;
                setDraft(text);
                setInvalid(false);
                setSelected(-1);
                setSuggestions(text.trim() ? props.history.suggest(text) : []);
              }}
              onKeyDown={handleAddressKey}
            />
          </div>
          <PopoverPortal
            open={hasSuggestions()}
            anchorEl={() => addressFieldEl}
            panelEl={suggestionsEl}
            placement="down"
            align="start"
            matchAnchorWidth
          >
            <div
              ref={(el) => {
                setSuggestionsEl(el);
                clampFloatingPopover(el);
              }}
              id={suggestionsId}
              role="listbox"
              aria-label={props.labels.suggestions}
              class={`ura-popover-portal-surface ${POPOVER_SURFACE_CLASS}`}
            >
              <For each={suggestions()}>
                {(entry, index) => (
                  <div role="presentation" class="flex min-w-0 items-center gap-1">
                    <UnstyledButton
                      id={optionId(index())}
                      type="button"
                      role="option"
                      tabindex={-1}
                      aria-selected={index() === selected() ? 'true' : 'false'}
                      variant="list-suggestion"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => navigate(entry.url)}
                    >
                      <span class="w-full truncate text-body">{entry.title || entry.url}</span>
                      <Show when={entry.title}>
                        <span class="w-full truncate text-caption text-fg-secondary">
                          {entry.url}
                        </span>
                      </Show>
                    </UnstyledButton>
                    <UnstyledButton
                      type="button"
                      aria-label={props.labels.removeSuggestion(entry.title || entry.url)}
                      variant="toolbar-icon"
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape') return;
                        input?.focus();
                        handleAddressKey(event);
                      }}
                      onClick={() => {
                        input?.focus();
                        props.history.remove(entry.url);
                        setSelected(-1);
                        setSuggestions(props.history.suggest(address()));
                      }}
                    >
                      <X aria-hidden="true" class={icon} />
                    </UnstyledButton>
                  </div>
                )}
              </For>
            </div>
          </PopoverPortal>
        </div>
        {props.trailing}
      </div>
      <LoadingBar active={loading()} label={props.labels.stop} />
    </div>
  );
}
