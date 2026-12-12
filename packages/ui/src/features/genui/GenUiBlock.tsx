import type { JSX } from '@solidjs/web';
import type { JsonPatchOp } from '@usagii/shared';
import { createMemo, Match, Show, Switch } from 'solid-js';
import { Badge, Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { type GenUiBlockState, resolveRootMacro } from '../../lib/genui-store';
import { type OpenUiActionPayload, OpenUiRenderer } from '../../primitives/genui/openui-solid';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import type {
  InlineBlockComponentProps,
  InlineBlockRegistry,
} from '../../registries/inlineBlockRegistry';
import { GenUiArchitectureStack } from './GenUiArchitectureStack';
import { GenUiChart } from './GenUiChart';
import { GenUiChoice } from './GenUiChoice';
import { GenUiCodeSnippet } from './GenUiCodeSnippet';
import { GenUiDiagram } from './GenUiDiagram';
import { GenUiForm } from './GenUiForm';
import { GenUiInfoCardGrid } from './GenUiInfoCardGrid';
import { GenUiKeyValueCard } from './GenUiKeyValueCard';
import { GenUiMediaCards } from './GenUiMediaCards';
import { GenUiMetricBars } from './GenUiMetricBars';
import { GenUiPagedPrompt } from './GenUiPagedPrompt';
import { GenUiSecretInput } from './GenUiSecretInput';
import { GenUiStatRow } from './GenUiStatRow';
import { GenUiStatusCards } from './GenUiStatusCards';
import { GenUiSteps } from './GenUiSteps';
import { GenUiTable } from './GenUiTable';
import { GenUiTabs } from './GenUiTabs';
import {
  GenUiOpenUiHostContext,
  type GenUiOpenUiHostContextValue,
  usagiiOpenUiLibrary,
} from './openui-library';

/** Metadata emitted when a user clicks Quote on any embedded GenUI block. */
export interface GenUiQuoteRequest {
  readonly blockId: string;
  readonly threadId?: string;
  readonly kind: string;
  readonly title: string;
  readonly anchorEl: HTMLButtonElement;
}

/**
 * @primitive GenUiBlock
 * @invariants
 * - Domain inline-block dispatcher for both OpenUI Lang streams (`state.openuiSource` rendered via
 *   `<OpenUiRenderer />`) and validated `UiMacro` types embedded via `<EmbeddedSection />`
 *   inside `<InlineBlockHost />` via `InlineBlockRegistry`.
 * - Zero layout chrome (`position: fixed`, custom modal backdrops, resize handles, or raw literals).
 * - Empty completed spec blocks (`isComplete && !macro && !openuiSource`) render nothing; streaming
 *   blocks without a resolved root yet render a calm embedded streaming skeleton inside `<EmbeddedSection busy />`.
 * @consumers `<Timeline />`, `<InlineBlockHost />`, `InlineBlockRegistry`, `AppShell.tsx`
 */
export interface GenUiBlockPayload {
  readonly block: GenUiBlockState;
  readonly turnActive: boolean;
  readonly onSubmit: (value: unknown) => Promise<void>;
  readonly onLocalPatch: (patches: readonly JsonPatchOp[]) => void;
  readonly onQuote?: (request: GenUiQuoteRequest) => void;
  readonly onContinueConversation?: (
    message: string,
    context?: Readonly<Record<string, unknown>>,
  ) => Promise<void> | void;
}

export function GenUiBlock(props: InlineBlockComponentProps<GenUiBlockPayload>): JSX.Element {
  const t = usePrimitiveTranslate();
  const macro = createMemo(() => resolveRootMacro(props.payload.block));
  const openuiSource = createMemo(() => {
    const raw = props.payload.block.state.openuiSource;
    return typeof raw === 'string' && raw.trim().length > 0 ? raw : undefined;
  });

  const makeQuoteHandler = (kind: string, title: string) =>
    props.payload.onQuote
      ? (anchorEl: HTMLButtonElement): void => {
          props.payload.onQuote?.({
            blockId: props.payload.block.blockId,
            threadId: props.payload.block.threadId,
            kind,
            title,
            anchorEl,
          });
        }
      : undefined;

  const hostContext: GenUiOpenUiHostContextValue = {
    status: () => props.payload.block.status,
    submittedValue: () => props.payload.block.submittedValue,
    rejectionCode: () => props.payload.block.rejectionCode,
    childStatus: (scopeKey) => {
      if (!scopeKey) return props.payload.block.status;
      const child = props.payload.block.childSubmissions?.[scopeKey];
      if (child) return child.status;
      return props.payload.block.status === 'aborted' || props.payload.block.status === 'streaming'
        ? props.payload.block.status
        : 'ready';
    },
    childSubmittedValue: (scopeKey) => {
      if (!scopeKey) return props.payload.block.submittedValue;
      return props.payload.block.childSubmissions?.[scopeKey]?.submittedValue;
    },
    childRejectionCode: (scopeKey) => {
      if (!scopeKey) return props.payload.block.rejectionCode;
      return props.payload.block.childSubmissions?.[scopeKey]?.rejectionCode;
    },
    turnActive: () => props.payload.turnActive,
    blockState: () => props.payload.block.state,
    makeQuoteHandler,
  };

  const handleOpenUiAction = (action: OpenUiActionPayload): void => {
    if (action.actionName === 'local_patch' && Array.isArray(action.context?.patches)) {
      props.payload.onLocalPatch(action.context.patches as readonly JsonPatchOp[]);
      return;
    }
    if (action.actionName === 'open_url' && typeof action.context?.url === 'string') {
      try {
        const parsed = new URL(action.context.url);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
        }
      } catch {
        // Ignore malformed URLs safely.
      }
      return;
    }
    if (
      action.actionName === 'continue_conversation' &&
      typeof action.context?.message === 'string'
    ) {
      if (props.payload.onContinueConversation) {
        void props.payload.onContinueConversation(action.context.message, action.context);
      }
      return;
    }
    if (action.actionName === 'submit' && action.context && 'value' in action.context) {
      void props.payload.onSubmit(action.context.value);
      return;
    }
    // Ignore unknown or malformed OpenUI actions instead of consuming the block's single-use submit.
  };

  const persistedOpenUiVars = (): Readonly<Record<string, unknown>> | undefined => {
    const raw = props.payload.block.state.openuiVars;
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      return raw as Readonly<Record<string, unknown>>;
    }
    return undefined;
  };

  const handleOpenUiStateChange = (nextState: Readonly<Record<string, unknown>>): void => {
    props.payload.onLocalPatch([{ op: 'add', path: '/state/openuiVars', value: nextState }]);
  };

  return (
    <Switch fallback={null}>
      <Match when={openuiSource()}>
        {(source) => (
          <GenUiOpenUiHostContext value={hostContext}>
            <Show when={props.payload.block.localSaveError}>
              <div
                class="flex items-center justify-between gap-2 px-3 py-1.5 mb-2 rounded-control border border-safety-warning-border bg-safety-warning-bg text-caption text-safety-warning-fg"
                role="status"
              >
                <span>Changes not saved to history yet.</span>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    const vars = persistedOpenUiVars();
                    if (vars) {
                      handleOpenUiStateChange(vars);
                    }
                  }}
                >
                  Retry save
                </Button>
              </div>
            </Show>
            <OpenUiRenderer
              library={usagiiOpenUiLibrary}
              streamText={source()}
              isStreaming={!props.payload.block.isComplete}
              initialState={persistedOpenUiVars()}
              onStateChange={handleOpenUiStateChange}
              onAction={handleOpenUiAction}
              fallback={
                !props.payload.block.isComplete ? (
                  <EmbeddedSection
                    busy
                    title={t('genui.streaming')}
                    badge={<Badge tone="info">{props.payload.block.sourceTier}</Badge>}
                  >
                    <div class="ura-genui-streaming-skeleton" />
                  </EmbeddedSection>
                ) : (
                  <EmbeddedSection
                    title="OpenUI Source"
                    badge={<Badge tone="neutral">{props.payload.block.sourceTier}</Badge>}
                  >
                    <pre class="ura-genui-code-block font-code text-caption text-fg-secondary">
                      {source()}
                    </pre>
                  </EmbeddedSection>
                )
              }
            />
          </GenUiOpenUiHostContext>
        )}
      </Match>
      <Match when={macro()?.type === 'Diagram' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'Diagram' ? (
            <GenUiDiagram
              kind={m.props.kind}
              code={m.props.code}
              onQuote={makeQuoteHandler('Diagram', `${m.props.kind} diagram`)}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'Table' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'Table' ? (
            <GenUiTable
              title={m.props.title}
              cols={m.props.cols}
              rows={m.props.rows}
              sortable={m.props.sortable}
              pageSize={m.props.pageSize}
              blockState={props.payload.block.state}
              onLocalPatch={props.payload.onLocalPatch}
              onQuote={makeQuoteHandler('Table', m.props.title ?? 'Table')}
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
              multiple={m.props.multiple}
              layout={m.props.layout}
              allowCustomAnswer={m.props.allowCustomAnswer}
              status={props.payload.block.status}
              submittedValue={props.payload.block.submittedValue}
              rejectionCode={props.payload.block.rejectionCode}
              turnActive={props.payload.turnActive}
              onSubmit={(value) => props.payload.onSubmit(value)}
              onQuote={makeQuoteHandler('Choice', m.props.q)}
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
              onQuote={makeQuoteHandler('Form', m.props.title)}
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
              onQuote={makeQuoteHandler('Tabs', m.props.items[0]?.label ?? 'Tabs')}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'KeyValueCard' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'KeyValueCard' ? (
            <GenUiKeyValueCard
              title={m.props.title}
              items={m.props.items}
              onQuote={makeQuoteHandler('KeyValueCard', m.props.title ?? 'Key-Value Summary')}
            />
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
              onQuote={makeQuoteHandler('ArchitectureStack', m.props.title ?? 'Architecture')}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'Steps' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'Steps' ? (
            <GenUiSteps
              title={m.props.title}
              items={m.props.items}
              onQuote={makeQuoteHandler('Steps', m.props.title ?? 'Steps')}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'MetricBars' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'MetricBars' ? (
            <GenUiMetricBars
              title={m.props.title}
              items={m.props.items}
              caption={m.props.caption}
              onQuote={makeQuoteHandler('MetricBars', m.props.title ?? 'Metrics')}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'StatusCards' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'StatusCards' ? (
            <GenUiStatusCards
              title={m.props.title}
              items={m.props.items}
              onQuote={makeQuoteHandler('StatusCards', m.props.title ?? 'Status')}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'SecretInput' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'SecretInput' ? (
            <GenUiSecretInput
              title={m.props.title}
              envVar={m.props.envVar}
              description={m.props.description}
              submitLabel={m.props.submitLabel}
              status={props.payload.block.status}
              submittedValue={props.payload.block.submittedValue}
              rejectionCode={props.payload.block.rejectionCode}
              turnActive={props.payload.turnActive}
              onSubmit={(value) => props.payload.onSubmit(value)}
              onQuote={makeQuoteHandler('SecretInput', m.props.title)}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'PagedPrompt' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'PagedPrompt' ? (
            <GenUiPagedPrompt
              title={m.props.title}
              pages={m.props.pages}
              status={props.payload.block.status}
              submittedValue={props.payload.block.submittedValue}
              rejectionCode={props.payload.block.rejectionCode}
              turnActive={props.payload.turnActive}
              onSubmit={(value) => props.payload.onSubmit(value)}
              onQuote={makeQuoteHandler('PagedPrompt', m.props.title)}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'StatRow' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'StatRow' ? (
            <GenUiStatRow
              title={m.props.title}
              items={m.props.items}
              onQuote={makeQuoteHandler('StatRow', m.props.title ?? 'Summary')}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'Chart' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'Chart' ? (
            <GenUiChart
              title={m.props.title}
              kind={m.props.kind}
              labels={m.props.labels}
              series={m.props.series}
              caption={m.props.caption}
              onQuote={makeQuoteHandler('Chart', m.props.title ?? `${m.props.kind} chart`)}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'InfoCardGrid' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'InfoCardGrid' ? (
            <GenUiInfoCardGrid
              title={m.props.title}
              subtitle={m.props.subtitle}
              chips={m.props.chips}
              items={m.props.items}
              onQuote={makeQuoteHandler('InfoCardGrid', m.props.title ?? 'Snapshot')}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'MediaCards' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'MediaCards' ? (
            <GenUiMediaCards
              title={m.props.title}
              subtitle={m.props.subtitle}
              layout={m.props.layout}
              items={m.props.items}
              onQuote={makeQuoteHandler('MediaCards', m.props.title ?? 'Media')}
            />
          ) : null
        }
      </Match>
      <Match when={macro()?.type === 'CodeSnippet' ? macro() : undefined} keyed>
        {(m) =>
          m.type === 'CodeSnippet' ? (
            <GenUiCodeSnippet
              filename={m.props.filename}
              language={m.props.language}
              code={m.props.code}
              highlightLines={m.props.highlightLines}
              onQuote={makeQuoteHandler(
                'CodeSnippet',
                m.props.filename ?? m.props.language ?? 'Code',
              )}
            />
          ) : null
        }
      </Match>
      <Match when={!macro() && !props.payload.block.isComplete}>
        <EmbeddedSection
          busy
          title={t('genui.streaming')}
          badge={<Badge tone="info">{props.payload.block.sourceTier}</Badge>}
        >
          <div class="ura-genui-streaming-skeleton" />
        </EmbeddedSection>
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
