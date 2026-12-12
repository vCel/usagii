import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import { PrimitiveI18nProvider } from '../components/primitives/shared';
import {
  Badge,
  EmptyState,
  GlassToastHost,
  Input,
  SegmentedControl,
  SmartScrollArea,
  Switch,
  type VerticalTabItem,
  VerticalTabList,
} from '../primitives';
import { Search, Sparkles } from '../primitives/icon';
import { ComponentDocPage } from './kit/ComponentDocPage';
import { animationDocs } from './kit/docs/animations';
import { auditDocs } from './kit/docs/audit';
import { buttonDocs } from './kit/docs/buttons';
import { displayDocs } from './kit/docs/display';
import { formDocs } from './kit/docs/forms';
import { foundationDocs } from './kit/docs/foundations';
import { genuiDocs } from './kit/docs/genui';
import { layoutDocs } from './kit/docs/layout';
import { motionAndBlockDocs } from './kit/docs/motionAndBlocks';
import { overlayDocs } from './kit/docs/overlays';
import { OverviewPage } from './kit/OverviewPage';
import { type ComponentDocEntry, DOC_SECTIONS } from './kit/types';

type ShowcaseMode = 'light' | 'dark' | 'hc';

const ALL_DOCS: readonly ComponentDocEntry[] = [
  ...foundationDocs,
  ...layoutDocs,
  ...buttonDocs,
  ...formDocs,
  ...overlayDocs,
  ...displayDocs,
  ...animationDocs,
  ...motionAndBlockDocs,
  ...genuiDocs,
  ...auditDocs,
];

function readInitialMode(): ShowcaseMode {
  if (typeof document === 'undefined') return 'light';
  const current = document.documentElement.getAttribute('data-mode');
  if (current === 'dark' || current === 'hc') return current;
  return 'light';
}

function readInitialDocId(): string {
  if (typeof window === 'undefined') return 'overview';
  const hash = window.location.hash.replace(/^#/, '').trim();
  if (hash && ALL_DOCS.some((entry) => entry.id === hash)) {
    return hash;
  }
  return 'overview';
}

export function ComponentKitShowcase() {
  const [mode, setMode] = createSignal<ShowcaseMode>(readInitialMode());
  const [activeId, setActiveId] = createSignal<string>(readInitialDocId());
  const [query, setQuery] = createSignal('');
  const [driftOnly, setDriftOnly] = createSignal(false);

  createEffect(mode, (nextMode) => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-mode', nextMode);
    }
  });

  const handleSelect = (id: string) => {
    setActiveId(id);
    if (typeof window !== 'undefined' && window.history?.replaceState) {
      const nextHash = id === 'overview' ? '' : `#${id}`;
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search}${nextHash}`,
      );
    }
  };

  const filteredDocs = createMemo(() => {
    const q = query().trim().toLowerCase();
    const onlyDrift = driftOnly();

    return ALL_DOCS.filter((entry) => {
      if (onlyDrift && entry.status !== 'drift' && entry.status !== 'legacy') return false;
      if (!q) return true;
      const haystack = [
        entry.name,
        entry.summary,
        entry.sourcePath,
        entry.driftNote ?? '',
        ...(entry.keywords ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  });

  const navItems = createMemo<VerticalTabItem[]>(() => {
    const items: VerticalTabItem[] = [];
    const overviewGroup = { id: 'overview', label: 'Getting Started' };
    if (!query().trim() && !driftOnly()) {
      items.push({ id: 'overview', label: 'Overview', group: overviewGroup });
    }

    const docs = filteredDocs();
    for (const sec of DOC_SECTIONS) {
      if (sec.id === 'overview') continue;
      const sectionDocs = docs.filter((entry) => entry.section === sec.id);
      const group = { id: sec.id, label: sec.label };
      for (const entry of sectionDocs) {
        items.push({
          id: entry.id,
          label: entry.name,
          detail:
            entry.status === 'drift' ? 'drift' : entry.status === 'legacy' ? 'legacy' : undefined,
          group,
        });
      }
    }
    return items;
  });

  const activeEntry = createMemo(() => {
    const id = activeId();
    if (id === 'overview') return null;
    return ALL_DOCS.find((entry) => entry.id === id) ?? null;
  });

  const activeIndex = createMemo(() => {
    const entry = activeEntry();
    if (!entry) return -1;
    return ALL_DOCS.findIndex((item) => item.id === entry.id);
  });

  const prevEntry = createMemo(() => {
    const idx = activeIndex();
    return idx > 0 ? ALL_DOCS[idx - 1] : undefined;
  });

  const nextEntry = createMemo(() => {
    const idx = activeIndex();
    return idx >= 0 && idx < ALL_DOCS.length - 1 ? ALL_DOCS[idx + 1] : undefined;
  });

  const driftCount = createMemo(
    () => ALL_DOCS.filter((e) => e.status === 'drift' || e.status === 'legacy').length,
  );

  return (
    <PrimitiveI18nProvider>
      <div
        data-component-kit-showcase="true"
      data-mode={mode()}
      class="h-screen w-full flex flex-col bg-bg-surface text-fg-primary font-ui overflow-hidden"
    >
      <header class="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 ura-divider-b bg-bg-surface shrink-0">
        <div class="flex items-center gap-2.5 min-w-0">
          <Sparkles class="w-4 h-4 text-accent-fg shrink-0" />
          <h1 class="m-0 text-body font-heading text-fg-primary truncate">
            @usagii/ui Component Kit
          </h1>
          <Badge tone="neutral">{`${ALL_DOCS.length} Pages`}</Badge>
          <Badge tone="warning">{`${driftCount()} With Drift`}</Badge>
        </div>

        <SegmentedControl
          ariaLabel="Showcase color mode"
          compact
          value={mode()}
          onChange={setMode}
          options={[
            { value: 'light', label: 'Usagi Light' },
            { value: 'dark', label: 'Usagi Dark' },
            { value: 'hc', label: 'High Contrast' },
          ]}
        />
      </header>

      <div class="flex-1 min-h-0 flex gap-2 p-2 overflow-hidden">
        <aside class="w-sidebar shrink-0 min-h-0 flex flex-col gap-3 p-2 overflow-hidden">
          <Input
            label="Search components"
            hideLabel
            type="search"
            value={query()}
            placeholder="Search components…"
            clearable
            onInput={setQuery}
          />
          <div class="px-1">
            <Switch label="Drift / legacy only" checked={driftOnly()} onChange={setDriftOnly} />
          </div>
          <SmartScrollArea class="flex-1 min-h-0">
            <Show
              when={navItems().length > 0}
              fallback={
                <EmptyState
                  compact
                  icon={<Search class="w-4 h-4" />}
                  description="No matching components."
                />
              }
            >
              <VerticalTabList
                ariaLabel="Component library navigation"
                variant="index"
                activeLine
                activeId={activeId()}
                onSelect={handleSelect}
                items={navItems()}
              />
            </Show>
          </SmartScrollArea>
        </aside>

        <main class="flex-1 min-w-0 min-h-0 rounded-panel border border-solid border-border-subtle bg-bg-canvas overflow-hidden flex flex-col">
          <SmartScrollArea class="flex-1 min-h-0">
            <div class="p-6 flex justify-center">
              <Show
                when={activeEntry()}
                fallback={<OverviewPage entries={filteredDocs()} onSelect={handleSelect} />}
              >
                {(entry) => (
                  <ComponentDocPage
                    entry={entry()}
                    prev={prevEntry()}
                    next={nextEntry()}
                    onSelect={handleSelect}
                  />
                )}
              </Show>
            </div>
          </SmartScrollArea>
        </main>
      </div>

      <GlassToastHost />
      </div>
    </PrimitiveI18nProvider>
  );
}
