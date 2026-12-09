/**
 * @primitive OpenUiRenderer
 * @invariants
 * - Framework-pure SolidJS renderer for OpenUI Lang (`@openuidev/lang-core`) with zero domain imports.
 * - Backs both the evaluated `ElementNode` tree and `$variables` local state with SolidJS
 *   `createStore` + `reconcile(..., { merge: true })` so streaming chunks mutate only changed leaf
 *   signals without unmounting parent cards.
 * - Executes OpenUI Lang `ActionPlan` sequences (`@Set`, `@Reset`, `@ToAssistant`, `@OpenUrl`,
 *   custom actions) and supports two-way `reactive(...)` `$variable` bindings via `useStateField`.
 * - Uses `cn()`, `<Show>`, `<For>`, and `<Dynamic>` exclusively (zero `classList`).
 * - Dispatches interactive actions via `onAction({ actionName, sourceComponentId, context })`.
 * @consumers `GenUiBlock`, all harnesses (`frontier-spec`), future standalone `@openuidev/solid-lang`
 */
import {
  ACTION_STEPS,
  type ActionPlan,
  createStore as createLangStore,
  createStreamingParser,
  type ElementNode,
  type EvalContext,
  type EvaluationContext,
  evaluate,
  evaluateRoot,
  isElementNode,
  type Store as LangStore,
  type ParseResult,
  resolveStateField,
  type StateField,
  type StreamParser,
} from '@openuidev/lang-core';
import type { ActionConfig } from '@openuidev/lang-core/runtime';
import { cn } from 'cn';
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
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

function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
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

function buildEvaluationContext(library: SolidLibrary, langStore: LangStore): EvaluationContext {
  const functions = buildRuntimeFunctions(library);
  const actions = library.toJSONSchema().actions;
  return {
    getState: (name: string) => langStore.get(normalizeVarName(name)),
    resolveRef: () => undefined,
    ...(functions ? { functions } : {}),
    ...(actions ? { actions } : {}),
  };
}

function evaluateParsedTree(
  result: ParseResult | null,
  library: SolidLibrary,
  langStore: LangStore,
): ElementNode | null {
  if (!result) return null;
  if (!result.root && !result.rootExpression) return null;

  const evalCtx: EvalContext = {
    library,
    store: langStore,
    ctx: buildEvaluationContext(library, langStore),
  };

  return evaluateRoot(result, evalCtx);
}

interface TreeStoreState {
  root: ElementNode | null;
  vars: Record<string, unknown>;
  fields: Record<string, unknown>;
}

interface NodeViewProps {
  readonly node: ElementNode;
  readonly library: SolidLibrary;
  readonly isStreaming: () => boolean;
  readonly getState: (name: string) => unknown;
  readonly setState: (name: string, value: unknown) => void;
  readonly useStateField: <T = unknown>(name: string, bindingValue: unknown) => StateField<T>;
  readonly dispatchAction: (
    sourceComponentId: string | undefined,
    actionName: string,
    context?: Readonly<Record<string, unknown>>,
  ) => void;
  readonly triggerAction: (
    sourceComponentId: string | undefined,
    userMessage: string,
    action?: ActionPlan | ActionConfig,
    formName?: string,
  ) => Promise<void>;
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
          useStateField={viewProps.useStateField}
          dispatchAction={viewProps.dispatchAction}
          triggerAction={viewProps.triggerAction}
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

  const handleTriggerAction = (
    userMessage: string,
    action?: ActionPlan | ActionConfig,
    formName?: string,
  ): Promise<void> => {
    const sourceId = viewProps.node.componentId ?? viewProps.node.statementId;
    return viewProps.triggerAction(sourceId, userMessage, action, formName);
  };

  return (
    <Show when={entry()}>
      {(resolved) => (
        <Dynamic
          component={resolved().component}
          props={viewProps.node.props}
          renderNode={renderNode}
          dispatchAction={handleDispatch}
          triggerAction={handleTriggerAction}
          useStateField={viewProps.useStateField}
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
    fields: {},
  });
  const [stateRevision, setStateRevision] = createSignal(0);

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

  const reevaluateAfterStateChange = (): void => {
    setTreeStore('vars', reconcile(langStore.getSnapshot(), { merge: true }));
    setStateRevision((n) => n + 1);
    const evaluated = evaluateParsedTree(lastParseResult, props.library, langStore);
    setTreeStore('root', reconcile(evaluated, { merge: true }));
    props.onStateChange?.({ ...langStore.getSnapshot() });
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
    setStateRevision((n) => n + 1);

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
    reevaluateAfterStateChange();
  };

  function useStateField<T = unknown>(name: string, bindingValue: unknown): StateField<T> {
    // Track reactive state revision and local field entry so Solid refreshes bound controls on
    // direct writes as well as @Set / @Reset action steps.
    stateRevision();
    void treeStore.fields[name];
    const evalCtx = buildEvaluationContext(props.library, langStore);
    const resolved = resolveStateField<T>(
      name,
      bindingValue,
      langStore,
      evalCtx,
      (fieldName) => treeStore.fields[fieldName],
      (fieldName, nextVal) => {
        setTreeStore('fields', fieldName, nextVal);
      },
    );
    return {
      name: resolved.name,
      value: resolved.value,
      isReactive: resolved.isReactive,
      setValue: (nextValue: T) => {
        resolved.setValue(nextValue);
        if (resolved.isReactive) {
          reevaluateAfterStateChange();
        }
      },
    };
  }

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

  const triggerAction = async (
    sourceComponentId: string | undefined,
    userMessage: string,
    action?: ActionPlan | ActionConfig,
    formName?: string,
  ): Promise<void> => {
    if (props.isStreaming) return;

    if (action && 'steps' in action && Array.isArray(action.steps)) {
      let stateMutated = false;
      for (const step of action.steps) {
        switch (step.type) {
          case ACTION_STEPS.Set: {
            if (!step.valueAST) break;
            const evalCtx = buildEvaluationContext(props.library, langStore);
            const evaluatedValue = evaluate(step.valueAST, evalCtx);
            langStore.set(normalizeVarName(step.target), evaluatedValue);
            stateMutated = true;
            break;
          }
          case ACTION_STEPS.Reset: {
            const decls = normalizeRecordKeys(lastParseResult?.stateDeclarations);
            for (const target of step.targets) {
              const key = normalizeVarName(target);
              langStore.set(key, decls[key] ?? null, { pristine: true });
            }
            stateMutated = true;
            break;
          }
          case ACTION_STEPS.ToAssistant: {
            if (stateMutated) {
              reevaluateAfterStateChange();
              stateMutated = false;
            }
            dispatchAction(sourceComponentId, 'continue_conversation', {
              message: step.message,
              ...(step.context !== undefined ? { context: step.context } : {}),
              ...(formName !== undefined ? { formName } : {}),
            });
            break;
          }
          case ACTION_STEPS.OpenUrl: {
            if (isSafeExternalUrl(step.url)) {
              dispatchAction(sourceComponentId, 'open_url', { url: step.url });
            }
            break;
          }
          case 'custom_action': {
            if (stateMutated) {
              reevaluateAfterStateChange();
              stateMutated = false;
            }
            dispatchAction(sourceComponentId, step.name, {
              ...step.params,
              ...(formName !== undefined ? { formName } : {}),
            });
            break;
          }
          default: {
            if (stateMutated) {
              reevaluateAfterStateChange();
              stateMutated = false;
            }
            const fallbackStep = step as { type: string; params?: Record<string, unknown> };
            dispatchAction(sourceComponentId, fallbackStep.type, {
              ...(fallbackStep.params ?? {}),
              ...(formName !== undefined ? { formName } : {}),
            });
            break;
          }
        }
      }
      if (stateMutated) {
        reevaluateAfterStateChange();
      }
      return;
    }

    if (action && !('steps' in action)) {
      dispatchAction(sourceComponentId, action.type ?? 'continue_conversation', {
        ...(action.params ?? {}),
        message: userMessage,
        ...(formName !== undefined ? { formName } : {}),
      });
      return;
    }

    dispatchAction(sourceComponentId, 'continue_conversation', {
      message: userMessage,
      ...(formName !== undefined ? { formName } : {}),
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
            useStateField={useStateField}
            dispatchAction={dispatchAction}
            triggerAction={triggerAction}
          />
        )}
      </Show>
    </div>
  );
}
