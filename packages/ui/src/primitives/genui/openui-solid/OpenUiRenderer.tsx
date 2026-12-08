/**
 * @primitive OpenUiRenderer
 * @invariants
 * - Framework-pure SolidJS renderer for OpenUI Lang (`@openuidev/lang-core`) with zero domain imports.
 * - Backs both the evaluated `ElementNode` tree and `$variables` local state with SolidJS
 *   `createStore` + `reconcile(..., { merge: true })` so streaming chunks mutate only changed leaf
 *   signals without unmounting parent cards.
 * - Uses `cn()`, `<Show>`, `<For>`, and `<Dynamic>` exclusively (zero `classList`).
 * - Dispatches interactive actions via `onAction({ actionName, sourceComponentId, context })`.
 * @consumers `GenUiBlock`, all harnesses (`frontier-spec`), future standalone `@openuidev/solid-lang`
 */
import {
  createStore as createLangStore,
  createStreamingParser,
  type ElementNode,
  type EvalContext,
  evaluateRoot,
  isElementNode,
  type Store as LangStore,
  type ParseResult,
  type StreamParser,
} from '@openuidev/lang-core';
import { cn } from 'cn';
import { createEffect, createMemo, For, type JSX, onCleanup, Show, untrack } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { Dynamic } from 'solid-js/web';
import type { OpenUiRendererProps, SolidLibrary } from './types';

function normalizeVarName(name: string): string {
  return name.startsWith('$') ? name : `$${name}`;
}

function normalizeRecordKeys(
  record: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!record) return out;
  for (const [key, value] of Object.entries(record)) {
    out[normalizeVarName(key)] = value;
  }
  return out;
}

function buildRuntimeFunctions(library: SolidLibrary): EvalContext['ctx']['functions'] {
  if (!library.functions) return undefined;
  const schemaFns = library.toJSONSchema().functions ?? {};
  const result: NonNullable<EvalContext['ctx']['functions']> = {};
  for (const [name, def] of Object.entries(library.functions)) {
    const schema = schemaFns[name];
    if (schema) {
      result[name] = { ...schema, fn: def.fn };
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function evaluateParsedTree(
  result: ParseResult | null,
  library: SolidLibrary,
  langStore: LangStore,
): ElementNode | null {
  if (!result) return null;
  if (!result.root && !result.rootExpression) return null;

  const functions = buildRuntimeFunctions(library);
  const actions = library.toJSONSchema().actions;
  const evalCtx: EvalContext = {
    library,
    store: langStore,
    ctx: {
      getState: (name: string) => langStore.get(normalizeVarName(name)),
      resolveRef: () => undefined,
      ...(functions ? { functions } : {}),
      ...(actions ? { actions } : {}),
    },
  };

  return evaluateRoot(result, evalCtx);
}

interface TreeStoreState {
  root: ElementNode | null;
  vars: Record<string, unknown>;
}

interface NodeViewProps {
  readonly node: ElementNode;
  readonly library: SolidLibrary;
  readonly isStreaming: () => boolean;
  readonly getState: (name: string) => unknown;
  readonly setState: (name: string, value: unknown) => void;
  readonly dispatchAction: (
    sourceComponentId: string | undefined,
    actionName: string,
    context?: Readonly<Record<string, unknown>>,
  ) => void;
}

function OpenUiNodeView(viewProps: NodeViewProps): JSX.Element {
  const entry = createMemo(() => viewProps.library.components[viewProps.node.typeName]);

  const renderNode = (value: unknown): JSX.Element => {
    if (value === null || value === undefined || typeof value === 'boolean') {
      return null;
    }
    if (typeof value === 'string' || typeof value === 'number') {
      return String(value);
    }
    if (Array.isArray(value)) {
      return <For each={value}>{(item) => renderNode(item)}</For>;
    }
    if (isElementNode(value)) {
      return (
        <OpenUiNodeView
          node={value}
          library={viewProps.library}
          isStreaming={viewProps.isStreaming}
          getState={viewProps.getState}
          setState={viewProps.setState}
          dispatchAction={viewProps.dispatchAction}
        />
      );
    }
    return null;
  };

  const handleDispatch = (
    actionName: string,
    context?: Readonly<Record<string, unknown>>,
  ): void => {
    const sourceId = viewProps.node.componentId ?? viewProps.node.statementId;
    viewProps.dispatchAction(sourceId, actionName, context);
  };

  return (
    <Show when={entry()}>
      {(resolved) => (
        <Dynamic
          component={resolved().component}
          props={viewProps.node.props}
          renderNode={renderNode}
          dispatchAction={handleDispatch}
          getState={viewProps.getState}
          setState={viewProps.setState}
          statementId={viewProps.node.statementId}
          componentId={viewProps.node.componentId}
          isStreaming={viewProps.isStreaming}
        />
      )}
    </Show>
  );
}

/**
 * Standalone SolidJS renderer for streaming OpenUI Lang programs.
 *
 * Uses `createStreamingParser` from `@openuidev/lang-core` and reconciles the evaluated
 * `ElementNode` tree and `$variables` into a SolidJS `createStore` so incremental chunks
 * update only changed leaf signals without unmounting parent components.
 */
export function OpenUiRenderer(props: OpenUiRendererProps): JSX.Element {
  const [treeStore, setTreeStore] = createStore<TreeStoreState>({
    root: null,
    vars: normalizeRecordKeys(untrack(() => props.initialState)),
  });

  const langStore = createLangStore();
  let lastParseResult: ParseResult | null = null;
  let lastLibraryId: string | null = null;
  let streamParser: StreamParser | null = null;

  const ensureParser = (library: SolidLibrary): StreamParser => {
    if (!streamParser || lastLibraryId !== library.__libraryId) {
      streamParser = createStreamingParser(library.toJSONSchema(), library.root);
      lastLibraryId = library.__libraryId;
    }
    return streamParser;
  };

  const syncStoreAndEvaluate = (result: ParseResult | null, library: SolidLibrary): void => {
    lastParseResult = result;
    const defaults = normalizeRecordKeys(result?.stateDeclarations);
    const initial = normalizeRecordKeys(props.initialState);
    const currentSnapshot = langStore.getSnapshot();
    const persisted: Record<string, unknown> = { ...initial };
    for (const [key, value] of Object.entries(currentSnapshot)) {
      if (value !== undefined) {
        persisted[normalizeVarName(key)] = value;
      }
    }
    langStore.initialize(defaults, persisted);
    setTreeStore('vars', reconcile(langStore.getSnapshot(), { merge: true }));

    const evaluated = evaluateParsedTree(result, library, langStore);
    setTreeStore('root', reconcile(evaluated, { merge: true }));
  };

  onCleanup(() => {
    langStore.dispose();
  });

  createEffect(() => {
    const library = props.library;
    const externalResult = props.parseResult;
    const text = props.streamText ?? '';
    const streaming = Boolean(props.isStreaming);
    // Track initialState changes reactively so restored state propagates.
    const _initial = props.initialState;
    void _initial;

    let parsed: ParseResult | null;
    if (externalResult !== undefined) {
      parsed = externalResult;
    } else if (text.trim().length === 0) {
      parsed = null;
    } else {
      const parser = ensureParser(library);
      parsed = parser.set(text, !streaming);
    }

    untrack(() => {
      syncStoreAndEvaluate(parsed, library);
      props.onParseResult?.(parsed);
    });
  });

  const getState = (name: string): unknown => {
    const key = normalizeVarName(name);
    return treeStore.vars[key];
  };

  const setState = (name: string, value: unknown): void => {
    const key = normalizeVarName(name);
    langStore.set(key, value);
    setTreeStore('vars', key, value);
    const evaluated = evaluateParsedTree(lastParseResult, props.library, langStore);
    setTreeStore('root', reconcile(evaluated, { merge: true }));
    props.onStateChange?.({ ...treeStore.vars });
  };

  const dispatchAction = (
    sourceComponentId: string | undefined,
    actionName: string,
    context?: Readonly<Record<string, unknown>>,
  ): void => {
    props.onAction?.({
      actionName,
      ...(sourceComponentId !== undefined ? { sourceComponentId } : {}),
      ...(context !== undefined ? { context } : {}),
    });
  };

  const isStreaming = (): boolean => Boolean(props.isStreaming);

  return (
    <div
      data-openui-renderer="true"
      data-openui-streaming={isStreaming() ? 'true' : 'false'}
      class={cn('flex flex-col gap-2', props.class)}
    >
      <Show when={treeStore.root} fallback={props.fallback ?? null}>
        {(rootNode) => (
          <OpenUiNodeView
            node={rootNode()}
            library={props.library}
            isStreaming={isStreaming}
            getState={getState}
            setState={setState}
            dispatchAction={dispatchAction}
          />
        )}
      </Show>
    </div>
  );
}
