import { createMemo, For } from 'solid-js';
import { ActionCardGrid, InfoCardGrid } from '../../primitives';
import { Bot, GitBranch, Sparkles } from '../../primitives/icon';
import { type ComponentDocEntry, DOC_SECTIONS } from './types';

export interface OverviewPageProps {
  readonly entries: readonly ComponentDocEntry[];
  readonly onSelect: (id: string) => void;
}

export function OverviewPage(props: OverviewPageProps) {
  const driftCount = createMemo(
    () => props.entries.filter((e) => e.status === 'drift' || e.status === 'legacy').length,
  );

  const sectionsWithEntries = createMemo(() =>
    DOC_SECTIONS.filter((sec) => sec.id !== 'overview')
      .map((sec) => ({
        section: sec,
        items: props.entries.filter((e) => e.section === sec.id),
      }))
      .filter((group) => group.items.length > 0),
  );

  return (
    <div class="flex flex-col gap-6 max-w-message-max w-full">
      <header class="flex flex-col gap-2 pb-4 ura-divider-b">
        <h2 class="m-0 text-heading font-heading text-fg-primary">Uraura Component Library</h2>
        <p class="m-0 text-body text-fg-secondary">
          Live, zero-drift documentation mounted directly from Solid 2.0 primitives, Hugeicons, and{' '}
          <code class="font-code text-caption">tokens.css</code>. Select any component in the
          sidebar or below to inspect its interactive playground, variants, API table, and usage
          rules.
        </p>
      </header>

      <InfoCardGrid
        chips={['Solid 2.0', 'Hugeicons', 'WCAG AA', 'Zero-Drift']}
        items={[
          {
            title: 'Documented Pages',
            metric: String(props.entries.length),
            metricContext: 'One page per primitive / system',
            tone: 'accent',
            icon: () => <Sparkles class="w-4 h-4" />,
          },
          {
            title: 'Codebase Scale',
            metric: '122',
            metricContext: '103 primitives + 19 legacy + 10 registries',
            tone: 'info',
            icon: () => <GitBranch class="w-4 h-4" />,
          },
          {
            title: 'Pages With Drift',
            metric: String(driftCount()),
            metricContext: 'Toggle "Drift only" in sidebar',
            tone: 'warning',
            icon: () => <Bot class="w-4 h-4" />,
          },
        ]}
      />

      <For each={sectionsWithEntries()}>
        {(group) => (
          <section class="flex flex-col gap-3">
            <h3 class="m-0 text-body font-label text-fg-primary">{group.section.label}</h3>
            <ActionCardGrid
              ariaLabel={`${group.section.label} components`}
              onOpen={props.onSelect}
              items={group.items.map((entry) => ({
                id: entry.id,
                label: entry.name,
                description: entry.summary,
                chips: [
                  entry.status === 'canonical'
                    ? { label: 'canonical', tone: 'success' as const }
                    : entry.status === 'drift'
                      ? { label: 'drift', tone: 'info' as const }
                      : { label: 'legacy', tone: 'neutral' as const },
                ],
              }))}
            />
          </section>
        )}
      </For>
    </div>
  );
}
