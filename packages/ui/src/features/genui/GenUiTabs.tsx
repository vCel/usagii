import type { JSX } from '@solidjs/web';
import type { JsonPatchOp } from '@usagii/shared';
import { createMemo, createSignal } from 'solid-js';
import { Tabs } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { renderSafeMarkdown } from '../../lib/markdown';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

export interface GenUiTabEntry {
  readonly label: string;
  readonly body: string;
}

export interface GenUiTabsProps {
  readonly items: readonly GenUiTabEntry[];
  readonly blockState: Readonly<Record<string, unknown>>;
  readonly onLocalPatch: (patches: readonly JsonPatchOp[]) => void;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Strips accidentally nested ```spec JSON fences inside tab markdown bodies and converts
 * simple KeyValueCard/Table spec payloads into clean readable markdown so raw internal spec
 * JSON is never exposed to the user.
 */
function cleanTabMarkdown(raw: string): string {
  return raw.replace(/```spec\s*\r?\n([\s\S]*?)```/gi, (_match, body: string) => {
    const lines = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const renderedParts: string[] = [];
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as {
          type?: string;
          props?: {
            title?: string;
            items?: Array<{ k?: string; v?: string }>;
            cols?: string[];
            rows?: string[][];
            q?: string;
            opts?: Array<{ label?: string; desc?: string }>;
          };
        };
        if (parsed.type === 'KeyValueCard' && Array.isArray(parsed.props?.items)) {
          const title = parsed.props.title ? `**${parsed.props.title}**\n\n` : '';
          const rows = parsed.props.items
            .filter((it) => it && typeof it.k === 'string')
            .map((it) => `- **${it.k}:** ${it.v ?? ''}`)
            .join('\n');
          if (rows) renderedParts.push(`${title}${rows}`);
        } else if (parsed.type === 'Table' && Array.isArray(parsed.props?.cols)) {
          const header = `| ${parsed.props.cols.join(' | ')} |`;
          const sep = `| ${parsed.props.cols.map(() => '---').join(' | ')} |`;
          const bodyRows = (parsed.props.rows ?? []).map((r) => `| ${r.join(' | ')} |`).join('\n');
          renderedParts.push([header, sep, bodyRows].filter(Boolean).join('\n'));
        } else if (parsed.type === 'Choice' && Array.isArray(parsed.props?.opts)) {
          const q = parsed.props.q ? `**${parsed.props.q}**\n\n` : '';
          const opts = parsed.props.opts
            .map((o) => `- **${o.label ?? ''}**${o.desc ? ` — ${o.desc}` : ''}`)
            .join('\n');
          renderedParts.push(`${q}${opts}`);
        }
      } catch {
        // Ignore unparseable spec JSON so raw protocol payloads never leak into tab prose.
      }
    }
    return renderedParts.join('\n\n');
  });
}

/**
 * Renders a GenUI `Tabs` macro embedded via `<EmbeddedSection />` with the compact underline
 * `<Tabs variant="compact" />` primitive and sanitized GFM Markdown bodies, persisting active
 * tab switches via non-blocking `/state/activeTab` patches.
 */
export function GenUiTabs(props: GenUiTabsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [localIndex, setLocalIndex] = createSignal(0);

  const activeIndex = createMemo(() => {
    const raw = props.blockState.activeTab;
    const candidate = typeof raw === 'number' && Number.isInteger(raw) ? raw : localIndex();
    if (props.items.length === 0) return 0;
    return Math.max(0, Math.min(props.items.length - 1, candidate));
  });

  const tabs = createMemo(() =>
    props.items.map((item, idx) => ({
      id: String(idx),
      label: item.label,
      panel: (
        <div
          class="ura-markdown text-body text-fg-primary"
          innerHTML={renderSafeMarkdown(cleanTabMarkdown(item.body), { streaming: false })}
        />
      ),
    })),
  );

  return (
    <EmbeddedSection onQuote={props.onQuote}>
      <Tabs
        variant="compact"
        ariaLabel={t('genui.tabs.title')}
        tabs={tabs()}
        value={String(activeIndex())}
        onChange={(nextId) => {
          const nextIdx = Number(nextId);
          if (!Number.isInteger(nextIdx)) return;
          setLocalIndex(nextIdx);
          props.onLocalPatch([{ op: 'add', path: '/state/activeTab', value: nextIdx }]);
        }}
      />
    </EmbeddedSection>
  );
}
