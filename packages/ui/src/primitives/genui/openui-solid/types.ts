/**
 * @primitive openui-solid types
 * @invariants
 * - 100% framework-pure SolidJS binding types for `@openuidev/lang-core`.
 * - Zero application, feature, or domain-schema imports (ready for standalone `@openuidev/solid-lang` extraction).
 * @consumers `openui-solid/define.ts`, `openui-solid/OpenUiRenderer.tsx`, `features/genui/openui-library.tsx`
 */
import type {
  ActionPlan,
  ComponentGroup,
  DefinedAction,
  DefinedComponent,
  DefinedFunction,
  Library,
  ParseResult,
  StateField,
} from '@openuidev/lang-core';
import type { ActionConfig } from '@openuidev/lang-core/runtime';
import type { JSX } from '@solidjs/web';
import type { z } from 'zod';

/** Structured action dispatched by interactive components rendered via `<OpenUiRenderer />`. */
export interface OpenUiActionPayload {
  readonly actionName: string;
  readonly sourceComponentId?: string;
  readonly context?: Readonly<Record<string, unknown>>;
}

/** Reactive render context passed to every SolidJS component registered via `defineComponent`. */
export interface OpenUiComponentRenderProps<P = Record<string, unknown>> {
  /** Reactive props proxy backed by SolidJS `createStore` + `reconcile`. */
  readonly props: P;
  /** Recursively renders a nested `ElementNode`, array of nodes, or primitive value. */
  readonly renderNode: (value: unknown) => JSX.Element;
  /** Dispatches a structured action payload to `<OpenUiRenderer onAction={...} />`. */
  readonly dispatchAction: (
    actionName: string,
    context?: Readonly<Record<string, unknown>>,
  ) => void;
  /**
   * Executes an OpenUI Lang `ActionPlan` (`@Set`, `@Reset`, `@ToAssistant`, `@OpenUrl`, `Action([...])`)
   * or legacy `ActionConfig` sequentially against the reactive store and host `onAction` callback.
   */
  readonly triggerAction: (
    userMessage: string,
    action?: ActionPlan | ActionConfig,
    formName?: string,
  ) => Promise<void>;
  /**
   * Resolves a two-way reactive `StateField<T>` for a prop declared with `reactive(...)`.
   * Writes update the bound `$variable` (or local field fallback) and re-evaluate dependent expressions.
   */
  readonly useStateField: <T = unknown>(name: string, bindingValue: unknown) => StateField<T>;
  /** Reads a reactive `$variable` from the OpenUI local state store. */
  readonly getState: (name: string) => unknown;
  /** Updates a reactive `$variable` in the OpenUI local state store. */
  readonly setState: (name: string, value: unknown) => void;
  /** Statement identifier from the parsed OpenUI Lang program, if present. */
  readonly statementId?: string;
  /** Stable component call identifier from the parsed OpenUI Lang program, if present. */
  readonly componentId?: string;
  /** Reactive accessor returning `true` while the stream is still in progress. */
  readonly isStreaming: () => boolean;
}

/** SolidJS renderer signature for a component defined with `defineComponent`. */
export type SolidComponentRenderer<P = Record<string, unknown>> = (
  ctx: OpenUiComponentRenderProps<P>,
) => JSX.Element;

/** Typed OpenUI component definition bound to a SolidJS renderer. */
export type SolidDefinedComponent<
  T extends z.ZodObject<z.ZodRawShape> = z.ZodObject<z.ZodRawShape>,
> = DefinedComponent<T, SolidComponentRenderer<z.infer<T>>>;

/** Configuration accepted by `defineComponent`. */
export interface DefineSolidComponentConfig<T extends z.ZodObject<z.ZodRawShape>> {
  readonly name: string;
  readonly props: T;
  readonly description: string;
  readonly component: SolidComponentRenderer<z.infer<T>>;
}

/** Configuration accepted by `defineLibrary`. */
export interface DefineSolidLibraryConfig {
  readonly components: readonly SolidDefinedComponent<any>[];
  readonly root?: string;
  readonly id?: string;
  readonly componentGroups?: ComponentGroup[];
  readonly functions?: DefinedFunction<any, any>[];
  readonly actions?: DefinedAction<any, string>[];
}

/** SolidJS component library wrapping `@openuidev/lang-core`'s `Library`. */
export type SolidLibrary = Required<Library<SolidComponentRenderer<any>, any>>;

/** Props for {@link OpenUiRenderer}. */
export interface OpenUiRendererProps {
  /** Component library created via `defineLibrary(...)`. */
  readonly library: SolidLibrary;
  /** Streaming or complete OpenUI Lang text to parse incrementally. */
  readonly streamText?: string;
  /** Optional pre-parsed `ParseResult` (takes precedence over `streamText` when provided). */
  readonly parseResult?: ParseResult | null;
  /** Whether the OpenUI Lang stream is still in progress. */
  readonly isStreaming?: boolean;
  /** Optional initial `$variable` state values (with or without leading `$`). */
  readonly initialState?: Readonly<Record<string, unknown>>;
  /** Callback invoked when an interactive component dispatches an action. */
  readonly onAction?: (payload: OpenUiActionPayload) => void;
  /** Callback invoked whenever local `$variables` state changes. */
  readonly onStateChange?: (state: Readonly<Record<string, unknown>>) => void;
  /** Callback invoked whenever incremental parsing yields a new `ParseResult`. */
  readonly onParseResult?: (result: ParseResult | null) => void;
  /** Optional container class name merged via `cn()`. */
  readonly class?: string;
  /** Optional fallback rendered before a root element is available. */
  readonly fallback?: JSX.Element;
}
