import { createMemo, createSignal, For, Show } from 'solid-js';
import { Badge } from '../../components/primitives/Badge';
import { Button, DataTable, InlineAlert, toast } from '../../primitives';
import { Check, Copy } from '../../primitives/icon';
import { type ComponentDocEntry, DOC_SECTIONS } from './types';

export interface ComponentDocPageProps {
  readonly entry: ComponentDocEntry;
  readonly prev?: ComponentDocEntry;
  readonly next?: ComponentDocEntry;
  readonly onSelect: (id: string) => void;
}

export function ComponentDocPage(props: ComponentDocPageProps) {
  const [copiedImport, setCopiedImport] = createSignal(false);

  const sectionLabel = createMemo(
    () => DOC_SECTIONS.find((s) => s.id === props.entry.section)?.label ?? props.entry.section,
  );

  const handleCopyImport = () => {
    const stmt = props.entry.importStatement;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(stmt).catch(() => {});
    }
    setCopiedImport(true);
    toast.info('Copied import statement');
    setTimeout(() => setCopiedImport(false), 1400);
  };

  const propRows = createMemo(() =>
    (props.entry.props ?? []).map((row) => [
      row.name,
      row.type,
      row.defaultValue ?? '—',
      row.description,
    ]),
  );

  return (
    <article data-doc-page={props.entry.id} class="flex flex-col gap-6 max-w-message-max w-full">
      {/* Header */}
      <header class="flex flex-col gap-3 pb-4 ura-divider-b">
        <div class="flex flex-wrap items-center gap-2 text-caption text-fg-muted">
          <span>{sectionLabel()}</span>
          <span>/</span>
          <span class="font-code text-fg-secondary">{props.entry.sourcePath}</span>
        </div>

        <div class="flex flex-wrap items-center gap-2.5">
          <h2 class="m-0 text-heading font-heading text-fg-primary">{props.entry.name}</h2>
          <Show when={props.entry.status === 'canonical'}>
            <Badge tone="success">Canonical</Badge>
          </Show>
          <Show when={props.entry.status === 'drift'}>
            <Badge tone="warning">Has Drift</Badge>
          </Show>
          <Show when={props.entry.status === 'legacy'}>
            <Badge tone="neutral">Legacy</Badge>
          </Show>
        </div>

        <p class="m-0 text-body text-fg-secondary">{props.entry.summary}</p>

        {/* Copyable import snippet */}
        <div class="flex items-center justify-between gap-3 rounded-control border border-solid border-border-subtle bg-bg-subtle px-3 py-2">
          <code class="text-code font-code text-fg-primary overflow-x-auto whitespace-nowrap">
            {props.entry.importStatement}
          </code>
          <Button
            size="xs"
            variant="ghost"
            leadingIcon={
              <Show when={copiedImport()} fallback={<Copy class="w-3.5 h-3.5" />}>
                <Check class="w-3.5 h-3.5 text-status-success-fg" />
              </Show>
            }
            onClick={handleCopyImport}
          >
            {copiedImport() ? 'Copied' : 'Copy'}
          </Button>
        </div>
      </header>

      {/* Drift callout */}
      <Show when={props.entry.driftNote}>
        {(note) => <InlineAlert tone="warning" message={note()} />}
      </Show>

      {/* Live Playground */}
      <section class="flex flex-col gap-2.5">
        <h3 class="m-0 text-body font-label text-fg-primary">Interactive Preview</h3>
        <div class="rounded-panel border border-solid border-border-subtle bg-bg-subtle p-5 flex flex-col gap-4">
          {props.entry.playground()}
        </div>
      </section>

      {/* Examples */}
      <Show when={(props.entry.examples?.length ?? 0) > 0}>
        <section class="flex flex-col gap-4">
          <h3 class="m-0 text-body font-label text-fg-primary">Variants &amp; Examples</h3>
          <For each={props.entry.examples ?? []}>
            {(example) => (
              <div class="flex flex-col gap-2 rounded-panel border border-solid border-border-subtle bg-bg-elevated p-4">
                <div class="flex flex-col gap-1">
                  <h4 class="m-0 text-body font-label text-fg-primary">{example.title}</h4>
                  <Show when={example.description}>
                    <p class="m-0 text-caption text-fg-muted">{example.description}</p>
                  </Show>
                </div>
                <div class="rounded-panel border border-solid border-border-subtle bg-bg-subtle p-4 flex flex-col gap-3">
                  {example.render()}
                </div>
              </div>
            )}
          </For>
        </section>
      </Show>

      {/* Props API Table */}
      <Show when={(props.entry.props?.length ?? 0) > 0}>
        <section class="flex flex-col gap-2.5">
          <h3 class="m-0 text-body font-label text-fg-primary">API Reference</h3>
          <DataTable columns={['Prop', 'Type', 'Default', 'Description']} rows={propRows()} />
        </section>
      </Show>

      {/* Usage Guidelines */}
      <Show when={props.entry.guidelines}>
        {(guide) => (
          <section class="flex flex-col gap-2.5">
            <h3 class="m-0 text-body font-label text-fg-primary">Usage Guidelines</h3>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div class="rounded-panel border border-solid border-status-success-border bg-status-success-bg p-3.5 flex flex-col gap-2">
                <span class="text-caption font-label text-status-success-fg">Do</span>
                <ul class="m-0 pl-4 flex flex-col gap-1 text-caption text-fg-primary">
                  <For each={guide().doUse}>{(line) => <li>{line}</li>}</For>
                </ul>
              </div>
              <div class="rounded-panel border border-solid border-safety-error-border bg-safety-error-bg p-3.5 flex flex-col gap-2">
                <span class="text-caption font-label text-safety-error-fg">Avoid</span>
                <ul class="m-0 pl-4 flex flex-col gap-1 text-caption text-fg-primary">
                  <For each={guide().avoid}>{(line) => <li>{line}</li>}</For>
                </ul>
              </div>
            </div>
          </section>
        )}
      </Show>

      {/* Prev / Next Footer */}
      <footer class="flex items-center justify-between gap-3 pt-4 ura-divider-t">
        <div>
          <Show when={props.prev}>
            {(prev) => (
              <Button size="sm" variant="secondary" onClick={() => props.onSelect(prev().id)}>
                {`← ${prev().name}`}
              </Button>
            )}
          </Show>
        </div>
        <div>
          <Show when={props.next}>
            {(next) => (
              <Button size="sm" variant="secondary" onClick={() => props.onSelect(next().id)}>
                {`${next().name} →`}
              </Button>
            )}
          </Show>
        </div>
      </footer>
    </article>
  );
}
