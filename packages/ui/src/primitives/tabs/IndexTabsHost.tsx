import type { JSX } from '@solidjs/web';
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  Show,
  useContext,
} from 'solid-js';
import { EXTERNAL_STORE_SIGNAL } from '../../lib/sync-signal';
import { SmartScrollArea } from '../controls/SmartScrollArea';
import { ChevronDown, ChevronLeft, Search, X } from '../icon';
import { VerticalTabList } from './VerticalTabList';

/** Retired binder tint (`--ura-section-1` … `--ura-section-7`); accepted for compatibility, not drawn. */
export type IndexTint = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** Navigation group of a tab; `label` is the visible, non-interactive heading above its first row. */
export interface IndexTabGroup {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

/** One navigation row. */
export interface IndexTab<TId extends string = string> {
  readonly id: TId;
  readonly label: string;
  /** Shown under the page title in the header. */
  readonly description?: string;
  readonly icon?: () => JSX.Element;
  readonly group?: IndexTabGroup;
  /** @deprecated Not drawn; kept so existing callers compile until they drop it. */
  readonly tint?: IndexTint;
}

/** One search hit; `entryId` matches a `[data-setting-id]` element inside the page. */
export interface IndexSearchHit<TId extends string = string> {
  readonly sectionId: TId;
  readonly sectionLabel: string;
  readonly entryId?: string;
  readonly label: string;
}

/** Optional search above the navigation. */
export interface IndexSearchConfig<TId extends string = string> {
  readonly label: string;
  readonly placeholder?: string;
  readonly clearLabel: string;
  readonly resultsLabel: string;
  readonly emptyLabel: string;
  readonly query: (text: string) => readonly IndexSearchHit<TId>[];
}

/** Props for {@link IndexTabsHost}. */
export interface IndexTabsHostProps<TId extends string = string> {
  readonly ariaLabel: string;
  /** Sidebar heading, decorative: the dialog title already names the hub. */
  readonly title?: string;
  /** Visible and accessible label of the narrow-width navigation toggle; defaults to `ariaLabel`. */
  readonly navToggleLabel?: string;
  readonly tabs: readonly IndexTab<TId>[];
  readonly value: TId;
  readonly onChange: (id: TId) => void;
  readonly search?: IndexSearchConfig<TId>;
  /**
   * Asked before leaving while a `useLeaveGuard` form is dirty; call `proceed` to discard and leave,
   * or `saveAndProceed` (when the dirty form supplies an `onSave` callback) to save first and leave on success.
   * Without it the host leaves immediately.
   */
  readonly confirmLeave?: (proceed: () => void, saveAndProceed?: () => Promise<boolean>) => void;
  /** Receives the guard API once, so the shell can route its own close through it. */
  readonly leaveGuardRef?: (api: IndexLeaveGuardApi) => void;
  /** The active page; the host draws the header and the independently scrolling body around it. */
  readonly children: JSX.Element;
}

/** A page nested under the active section; the header then reads "< Parent / title". */
export interface IndexSubpage {
  readonly title: string;
  /** Optional parent label for the hover-expanding back breadcrumb (defaults to the section label). */
  readonly parentLabel?: string;
  /** Replaces the section description in the header while the sub-page is open. */
  readonly description?: string;
  /** Returns to the parent page; called by the header's back control and by Escape inside the page. */
  readonly onBack: () => void;
}

const IndexSubpageContext = createContext<((page: IndexSubpage | null) => void) | null>(null);

/**
 * Lets a section inside {@link IndexTabsHost} announce (or clear, with `null`) a nested sub-page. The section owns
 * what it renders; the host only draws the hover-expanding breadcrumb header and routes back. Outside a host it is a no-op.
 */
export function useIndexSubpage(): (page: IndexSubpage | null) => void {
  return useContext(IndexSubpageContext) ?? (() => {});
}

/** Optional in-page search control rendered inline in the {@link IndexTabsHost} header bar. */
export interface IndexHeaderSearch {
  readonly label: string;
  readonly placeholder?: string;
  readonly value: () => string;
  readonly onInput: (value: string) => void;
  readonly clearLabel?: string;
}

const IndexHeaderSearchContext = createContext<((config: IndexHeaderSearch | null) => void) | null>(
  null,
);

/**
 * Lets a searchable section inside {@link IndexTabsHost} place its search input inline in the
 * host's `60px` header row (aligned with the sidebar title and beside the modal close button).
 * Sections without in-page search simply do not call this hook. Returns `null` outside a host.
 */
export function useIndexHeaderSearch(): ((config: IndexHeaderSearch | null) => void) | null {
  return useContext(IndexHeaderSearchContext);
}

interface LeaveGuardEntry {
  readonly isDirty: () => boolean;
  readonly onSave?: () => Promise<boolean> | boolean;
  readonly isBlocked?: () => boolean;
}

const IndexLeaveGuardContext = createContext<((entry: LeaveGuardEntry) => () => void) | null>(null);

/**
 * Lets a form inside {@link IndexTabsHost} report unsaved edits. While `isBlocked()` is true (e.g. a save
 * is in flight), leaving is ignored until the save settles so a half-written draft cannot be discarded mid-flight.
 * While `isDirty()` is true, leaving through the host first asks `confirmLeave`. When `onSave` is passed,
 * the confirm dialog can offer "Save & Continue" and proceed only if `onSave()` resolves to `true`.
 */
export function useLeaveGuard(
  isDirty: () => boolean,
  onSave?: () => Promise<boolean> | boolean,
  isBlocked?: () => boolean,
): void {
  const register = useContext(IndexLeaveGuardContext);
  if (!register) return;
  onCleanup(register({ isDirty, onSave, isBlocked }));
}

/** Handed to the shell (`leaveGuardRef`) so closing Settings honours the same guard as in-host navigation. */
export interface IndexLeaveGuardApi {
  /** Runs `proceed` now if nothing is dirty, otherwise only after `confirmLeave` accepts. */
  readonly requestLeave: (proceed: () => void) => void;
  /**
   * Guarded jump to a section's main page: also leaves an open sub-page when `id` is already the active section
   * (where a plain `onChange` would be a no-op and Discard would discard nothing).
   */
  readonly goToSection: (id: string) => void;
}

const FLASH_MS = 1600;

/**
 * @primitive IndexTabsHost
 * @invariants
 * - Two-column settings frame: a flat sidebar (title, optional search, grouped icon rows in a
 *   `<VerticalTabList variant="index" activeLine />`) beside a page (`role="tabpanel"`, labelled by the active row).
 * - The navigation's single active selection line slides to the selected row on the `soft` spring; it is decorative
 *   (`aria-hidden`), so focus, roving keyboard order and page content are unaffected.
 * - The page header (56px, non-scrolling) carries the active row's label and description, with end padding
 *   reserved for the shell's single close affordance; only the page body scrolls, as does the navigation.
 * - Narrow containers (≤640px) collapse navigation behind a disclosure (`aria-expanded`, `aria-controls`); the
 *   active page stays rendered and visible.
 * - Explicit activation (pointer click, Enter or Space on a row) and search selection close the narrow navigation.
 *   Focus moves to the disclosure, or to the chosen setting for a search hit, so nothing keeps focus while hidden.
 *   Arrow-key browsing only moves focus (manual activation), so it neither closes the narrow navigation nor
 *   trips the leave guard.
 * - Search replaces the navigation with results while text is present; picking a hit selects its section, clears
 *   the query, scrolls `[data-setting-id]` into view, flashes it and focuses its first control. Escape clears.
 * - Fills the height its parent gives it (bounded by the viewport) so switching sections never resizes the modal.
 * - Sub-pages: a section calls `useIndexSubpage()` to open a nested page; the header then reads
 *   "Section / Sub-page" with the section name as a back button, Escape inside the page steps back first, and
 *   switching sections drops the sub-page. The host holds only the title and back action, never the page content.
 * - Leave guard: forms call `useLeaveGuard(isDirty)`; while any is dirty, switching section, picking a search hit,
 *   or leaving a sub-page first asks `confirmLeave(proceed)`, and `leaveGuardRef` hands the shell the same check for
 *   closing Settings. Without `confirmLeave` the host leaves immediately.
 * - Zero `features/*` imports; content arrives as `children` (e.g. from `SettingsRegistry`).
 * @consumers `AppShell.tsx` Settings hub (via `SettingsRegistry`), future Extensions/Diagnostics sub-areas
 */
export function IndexTabsHost<TId extends string = string>(
  props: IndexTabsHostProps<TId>,
): JSX.Element {
  const uid = createUniqueId();
  const tabPrefix = `ura-index-tab-${uid}`;
  const panelId = `ura-index-panel-${uid}`;
  const navId = `ura-index-nav-${uid}`;
  const [query, setQuery] = createSignal('');
  const [navOpen, setNavOpen] = createSignal(false);
  let bodyEl: HTMLElement | undefined;
  let detachBodyScroll: (() => void) | undefined;
  onCleanup(() => detachBodyScroll?.());
  /** True while the page body is scrolled away from the top (drives the header's soft edge). */
  const [bodyScrolled, setBodyScrolled] = createSignal(false);
  let inputEl: HTMLInputElement | undefined;
  let resultsEl: HTMLUListElement | undefined;
  let navEl: HTMLDivElement | undefined;
  let toggleEl: HTMLButtonElement | undefined;
  let headingEl: HTMLHeadingElement | undefined;

  const guards = new Set<LeaveGuardEntry>();
  const registerGuard = (entry: LeaveGuardEntry): (() => void) => {
    guards.add(entry);
    return () => guards.delete(entry);
  };
  const requestLeave = (proceed: () => void): void => {
    const entries = Array.from(guards);
    if (entries.some((entry) => entry.isBlocked?.() === true)) {
      return;
    }
    const dirtyGuards = entries.filter((entry) => entry.isDirty());
    if (dirtyGuards.length > 0 && props.confirmLeave) {
      const savers = dirtyGuards
        .map((g) => g.onSave)
        .filter((fn): fn is NonNullable<typeof fn> => fn !== undefined);
      const saveAndProceed =
        savers.length > 0
          ? async (): Promise<boolean> => {
              for (const save of savers) {
                const ok = await save();
                if (!ok) return false;
              }
              proceed();
              return true;
            }
          : undefined;
      props.confirmLeave(proceed, saveAndProceed);
    } else {
      proceed();
    }
  };
  // goToSection needs the sub-page signal, so the API is handed out once that exists (below).

  // Cross-component channel: child sections write it through IndexSubpageContext, including on unmount.
  const [subpage, setSubpage] = createSignal<IndexSubpage | null>(null, EXTERNAL_STORE_SIGNAL);
  const [headerSearch, setHeaderSearch] = createSignal<IndexHeaderSearch | null>(
    null,
    EXTERNAL_STORE_SIGNAL,
  );
  props.leaveGuardRef?.({
    requestLeave,
    goToSection: (id) =>
      requestLeave(() => {
        const page = subpage();
        if (page !== null) {
          page.onBack();
          setSubpage(null);
        }
        props.onChange(id as TId);
      }),
  });
  // A sub-page belongs to its section: switching sections drops it.
  let initializedSection = false;
  createEffect(
    () => props.value,
    () => {
      if (!initializedSection) {
        initializedSection = true;
        return;
      }
      setSubpage(null);
      setHeaderSearch(null);
    },
  );
  // Each page change starts at the top of the body.
  let initializedSubpage = false;
  createEffect(subpage, () => {
    if (!initializedSubpage) {
      initializedSubpage = true;
      return;
    }
    bodyEl?.scrollTo?.({ top: 0 });
  });

  const activeIndex = createMemo(() => props.tabs.findIndex((tab) => tab.id === props.value));
  const active = createMemo(() => props.tabs[activeIndex()] ?? props.tabs[0]);
  const hits = createMemo(() => {
    const text = query().trim();
    return text.length > 0 && props.search ? props.search.query(text) : [];
  });
  const searching = (): boolean => query().trim().length > 0;

  const isShown = (node: HTMLElement | undefined): boolean =>
    node !== undefined && getComputedStyle(node).display !== 'none';

  const closeNav = (restoreFocus: boolean): void => {
    const focusInNav = navEl?.contains(document.activeElement) === true;
    setNavOpen(false);
    if ((restoreFocus || focusInNav) && isShown(toggleEl)) toggleEl?.focus();
  };

  const revealEntry = (entryId: string): void => {
    const run = (): void => {
      const row = Array.from(bodyEl?.querySelectorAll<HTMLElement>('[data-setting-id]') ?? []).find(
        (node) => node.getAttribute('data-setting-id') === entryId,
      );
      // The results list that held focus is gone; never leave focus on <body>.
      if (!row) {
        headingEl?.focus();
        return;
      }
      row.scrollIntoView?.({ block: 'center' });
      row.setAttribute('data-setting-flash', 'true');
      setTimeout(() => row.removeAttribute('data-setting-flash'), FLASH_MS);
      row
        .querySelector<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), [role="radio"], [tabindex="0"]',
        )
        ?.focus({ preventScroll: true });
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else run();
  };

  const pick = (hit: IndexSearchHit<TId>): void => {
    requestLeave(() => {
      // A hit in the current section can't rely on the section-change reset: leave its sub-page first, so the
      // section's main page (where the hit's row lives) is what gets revealed.
      const page = subpage();
      if (hit.sectionId === props.value && page !== null) {
        page.onBack();
        setSubpage(null);
      }
      props.onChange(hit.sectionId);
      setQuery('');
      setNavOpen(false);
      if (hit.entryId) revealEntry(hit.entryId);
      else headingEl?.focus();
    });
  };

  const backFromSubpage = (page: IndexSubpage): void => {
    requestLeave(() => {
      page.onBack();
      headingEl?.focus();
    });
  };

  const focusResult = (index: number): void => {
    resultsEl?.querySelectorAll<HTMLButtonElement>('button')[index]?.focus();
  };

  return (
    <div class="ura-index" data-index-tabs-host="true" data-nav-open={navOpen() ? 'true' : 'false'}>
      <div class="ura-index-layout">
        <div class="ura-index-rail">
          <Show when={props.title}>
            {(title) => (
              <div class="ura-index-brand" aria-hidden="true">
                {title()}
              </div>
            )}
          </Show>

          <Show when={props.search}>
            {(search) => (
              <div class="ura-index-search">
                <Search class="ura-index-search-icon" aria-hidden="true" />
                <input
                  ref={inputEl}
                  type="search"
                  class="ura-index-search-input"
                  aria-label={search().label}
                  placeholder={search().placeholder ?? search().label}
                  value={query()}
                  spellcheck="false"
                  autocomplete="off"
                  onInput={(event) => setQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && query().length > 0) {
                      event.preventDefault();
                      event.stopPropagation();
                      setQuery('');
                    } else if (event.key === 'ArrowDown' && hits().length > 0) {
                      event.preventDefault();
                      focusResult(0);
                    } else if (event.key === 'Enter') {
                      const first = hits()[0];
                      if (first) {
                        event.preventDefault();
                        pick(first);
                      }
                    }
                  }}
                />
                <Show when={query().length > 0}>
                  <button
                    type="button"
                    class="ura-index-search-clear"
                    aria-label={search().clearLabel}
                    title={search().clearLabel}
                    onClick={() => {
                      setQuery('');
                      inputEl?.focus();
                    }}
                  >
                    <X class="w-3 h-3 stroke-icon" aria-hidden="true" />
                  </button>
                </Show>
              </div>
            )}
          </Show>

          <Show when={searching() && props.search}>
            {(search) => (
              <Show
                when={hits().length > 0}
                fallback={
                  <p class="ura-index-empty" role="status">
                    {search().emptyLabel}
                  </p>
                }
              >
                <ul ref={resultsEl} class="ura-index-results" aria-label={search().resultsLabel}>
                  <For each={hits()}>
                    {(hit, index) => (
                      <li>
                        <button
                          type="button"
                          class="ura-index-result"
                          onClick={() => pick(hit)}
                          onKeyDown={(event) => {
                            if (event.key === 'ArrowDown') {
                              event.preventDefault();
                              focusResult(Math.min(hits().length - 1, index() + 1));
                            } else if (event.key === 'ArrowUp') {
                              event.preventDefault();
                              if (index() === 0) inputEl?.focus();
                              else focusResult(index() - 1);
                            } else if (event.key === 'Escape') {
                              event.preventDefault();
                              event.stopPropagation();
                              setQuery('');
                              inputEl?.focus();
                            }
                          }}
                        >
                          <span class="ura-index-result-text">
                            <span class="truncate">{hit.label}</span>
                            <Show when={hit.entryId}>
                              <span class="ura-index-result-section truncate">
                                {hit.sectionLabel}
                              </span>
                            </Show>
                          </span>
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            )}
          </Show>

          <button
            ref={toggleEl}
            type="button"
            class="ura-index-nav-toggle"
            aria-expanded={navOpen() ? 'true' : 'false'}
            aria-controls={navId}
            hidden={searching()}
            onClick={() => setNavOpen(!navOpen())}
          >
            <span class="ura-index-nav-toggle-name">{props.navToggleLabel ?? props.ariaLabel}</span>
            <span class="ura-index-nav-toggle-value">{active()?.label}</span>
            <ChevronDown class="ura-index-nav-toggle-chevron" aria-hidden="true" />
          </button>

          <div ref={navEl} id={navId} class="ura-index-tabs" hidden={searching()}>
            <SmartScrollArea class="ura-index-nav-scroll">
              <VerticalTabList
                variant="index"
                activation="manual"
                activeLine
                ariaLabel={props.ariaLabel}
                idPrefix={tabPrefix}
                controls={panelId}
                items={props.tabs.map((tab) => ({
                  id: tab.id,
                  label: tab.label,
                  icon: tab.icon,
                  group: tab.group,
                  closable: false,
                }))}
                activeId={props.value}
                onSelect={(id) => {
                  if (id !== props.value) requestLeave(() => props.onChange(id as TId));
                }}
                onActivate={() => closeNav(true)}
              />
            </SmartScrollArea>
          </div>
        </div>

        <section
          id={panelId}
          role="tabpanel"
          aria-labelledby={active() ? `${tabPrefix}-${active()?.id}` : undefined}
          class="ura-index-sheet"
          data-subpage={subpage() ? 'true' : undefined}
          data-scrolled={bodyScrolled() ? 'true' : undefined}
          onKeyDown={(event) => {
            const page = subpage();
            if (event.key !== 'Escape' || page === null || event.defaultPrevented) return;
            // Escape steps back out of the sub-page before it may close the whole dialog.
            event.preventDefault();
            event.stopPropagation();
            backFromSubpage(page);
          }}
        >
          <header class="ura-index-sheet-head">
            <div class="ura-index-sheet-head-row">
              <h2 ref={headingEl} class="ura-index-sheet-title" tabindex={-1}>
                <Show when={subpage()} fallback={active()?.label}>
                  {(page) => (
                    <span class="ura-index-crumb-group">
                      <button
                        type="button"
                        class="ura-index-crumb"
                        onClick={() => backFromSubpage(page())}
                      >
                        <ChevronLeft class="ura-index-crumb-icon" aria-hidden="true" />
                        <span class="ura-index-crumb-label-wrap">
                          <span class="ura-index-crumb-label">
                            {page().parentLabel ?? active()?.label}
                          </span>
                        </span>
                      </button>
                      <span class="ura-index-crumb-sep-wrap" aria-hidden="true">
                        <span class="ura-index-crumb-sep">/</span>
                      </span>
                      <span class="ura-index-crumb-current">{page().title}</span>
                    </span>
                  )}
                </Show>
              </h2>
              <Show when={headerSearch()}>
                {(cfg) => {
                  const searchValue = () => cfg().value();
                  return (
                    <div class="ura-index-header-search">
                      <Search class="ura-index-header-search-icon" aria-hidden="true" />
                      <input
                        type="search"
                        class="ura-index-header-search-input"
                        aria-label={cfg().label}
                        placeholder={cfg().placeholder ?? cfg().label}
                        value={searchValue()}
                        onInput={(e) => cfg().onInput(e.currentTarget.value)}
                      />
                      <Show when={searchValue().length > 0}>
                        <button
                          type="button"
                          class="ura-index-header-search-clear"
                          aria-label={cfg().clearLabel ?? 'Clear'}
                          onClick={() => cfg().onInput('')}
                        >
                          <X class="stroke-icon w-3 h-3" aria-hidden="true" />
                        </button>
                      </Show>
                    </div>
                  );
                }}
              </Show>
            </div>
            <Show when={subpage()?.description ?? active()?.description}>
              {(description) => <p class="ura-index-sheet-description">{description()}</p>}
            </Show>
          </header>
          <SmartScrollArea
            class="ura-index-sheet-scroll"
            viewportClass="ura-index-sheet-body"
            viewportRef={(el) => {
              detachBodyScroll?.();
              bodyEl = el;
              // Soft scroll edge: the header's fade only appears once content sits beneath it.
              const onScroll = () => setBodyScrolled(el.scrollTop > 1);
              el.addEventListener('scroll', onScroll, { passive: true });
              detachBodyScroll = () => el.removeEventListener('scroll', onScroll);
              onScroll();
            }}
          >
            <IndexSubpageContext value={setSubpage}>
              <IndexHeaderSearchContext value={setHeaderSearch}>
                <IndexLeaveGuardContext value={registerGuard}>
                  {props.children}
                </IndexLeaveGuardContext>
              </IndexHeaderSearchContext>
            </IndexSubpageContext>
          </SmartScrollArea>
        </section>
      </div>
    </div>
  );
}
