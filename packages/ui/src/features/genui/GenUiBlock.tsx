import type { JsonPatchOp } from '@usagii/shared';
import { createMemo, type JSX, Match, Switch } from 'solid-js';
import { Badge } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { type GenUiBlockState, resolveRootMacro } from '../../lib/genui-store';
import { Sparkles } from '../../primitives/icon';
import { CollapsibleCard } from '../../primitives/inline-block/CollapsibleCard';
import type {
  InlineBlockComponentProps,
  InlineBlockRegistry,
} from '../../registries/inlineBlockRegistry';
import { GenUiArchitectureStack } from './GenUiArchitectureStack';
import { GenUiChoice } from './GenUiChoice';
import { GenUiDiagram } from './GenUiDiagram';
import { GenUiForm } from './GenUiForm';
import { GenUiKeyValueCard } from './GenUiKeyValueCard';
import { GenUiMetricBars } from './GenUiMetricBars';
import { GenUiStatusCards } from './GenUiStatusCards';
import { GenUiSteps } from './GenUiSteps';
import { GenUiTable } from './GenUiTable';
import { GenUiTabs } from './GenUiTabs';

/**
 * @primitive GenUiBlock
 * @invariants
 * - Domain inline-block dispatcher for the 6 validated `UiMacro` types (`Diagram`, `Table`, `Choice`,
 *   `Form`, `Tabs`, `KeyValueCard`), mounted strictly inside `<InlineBlockHost />` via `InlineBlockRegistry`.
 * - Zero layout chrome (`position: fixed`, custom modal backdrops, resize handles, or raw literals).
 * - Empty completed spec blocks (`isComplete && !macro`) render nothing; streaming blocks without a
 *   resolved root macro yet render a compact streaming status card.
 * @consumers `<Timeline />`, `<InlineBlockHost />`, `InlineBlockRegistry`, `AppShell.tsx`
 */
export interface GenUiBlockPayload {
  readonly block: GenUiBlockState;
  readonly turnActive: boolean;
  readonly onSubmit: (value: unknown) => Promise<void>;
  readonly onLocalPatch: (patches: readonly JsonPatchOp[]) => void;
}

export function GenUiBlock(props: InlineBlockComponentProps<GenUiBlockPayload>): JSX.Element {
  const t = usePrimitiveTranslate();
  const macro = createMemo(() => resolveRootMacro(props.payload.block));

  return (
    <Switch fallback={null}>
      <Match when={macro()?.type === 'Diagram' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'Diagram' ? <GenUiDiagram kind={m.props.kind} code={m.props.code} /> : null
        }
      </Match>
      <Match when={macro()?.type === 'Table' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'Table' ? (
            <GenUiTable
              cols={m.props.cols}
              rows={m.props.rows}
              sortable={m.props.sortable}
              blockState={props.payload.block.state}
              onLocalPatch={props.payload.onLocalPatch}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'Choice' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'Choice' ? (
            <GenUiChoice
              question={m.props.q}
              options={m.props.opts}
              submitLabel={m.props.submitLabel}
              status={props.payload.block.status}
              submittedValue={props.payload.block.submittedValue}
              rejectionCode={props.payload.block.rejectionCode}
              turnActive={props.payload.turnActive}
              onSubmit={(value) => props.payload.onSubmit(value)}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'Form' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'Form' ? (
            <GenUiForm
              title={m.props.title}
              fields={m.props.fields}
              status={props.payload.block.status}
              submittedValue={props.payload.block.submittedValue}
              rejectionCode={props.payload.block.rejectionCode}
              turnActive={props.payload.turnActive}
              onSubmit={(values) => props.payload.onSubmit(values)}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'Tabs' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'Tabs' ? (
            <GenUiTabs
              items={m.props.items}
              blockState={props.payload.block.state}
              onLocalPatch={props.payload.onLocalPatch}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'KeyValueCard' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'KeyValueCard' ? (
            <GenUiKeyValueCard title={m.props.title} items={m.props.items} />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'ArchitectureStack' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'ArchitectureStack' ? (
            <GenUiArchitectureStack
              title={m.props.title}
              layers={m.props.layers}
              caption={m.props.caption}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'Steps' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'Steps' ? <GenUiSteps title={m.props.title} items={m.props.items} /> : null
        }
      </Match>
      <Match when={macro()?.type === 'MetricBars' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'MetricBars' ? (
            <GenUiMetricBars
              title={m.props.title}
              items={m.props.items}
              caption={m.props.caption}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'StatusCards' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'StatusCards' ? (
            <GenUiStatusCards title={m.props.title} items={m.props.items} />
          ) : null
        }
      </Match>
      <Match when={!macro() && !props.payload.block.isComplete}>
        <CollapsibleCard
          title={t('genui.streaming')}
          icon={<Sparkles class="w-4 h-4 stroke-icon text-fg-muted" aria-hidden="true" />}
          statusBadge={<Badge tone="info">{props.payload.block.sourceTier}</Badge>}
        >
          <div class="ura-genui-streaming-skeleton" aria-busy="true" />
        </CollapsibleCard>
      </Match>
    </Switch>
  );
}

/** Registers the built-in GenUI inline block renderer on `registry`. */
export function registerGenUiInlineBlocks(registry: InlineBlockRegistry): () => void {
  return registry.register<GenUiBlockPayload>({
    kind: 'genui-block',
    label: 'Generative UI',
    component: GenUiBlock,
  });
}

/** Ensures the GenUI inline block renderer is registered without overwriting custom overrides. */
export function ensureGenUiInlineBlocks(registry: InlineBlockRegistry): void {
  if (!registry.has('genui-block')) {
    registerGenUiInlineBlocks(registry);
  }
}
