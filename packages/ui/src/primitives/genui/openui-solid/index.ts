/**
 * @primitive openui-solid
 * @invariants
 * - Standalone, framework-pure SolidJS renderer binding for `@openuidev/lang-core`.
 * - Zero imports from application features, adapters, or domain schemas (`uraura`/`usagii`).
 * - Backed by SolidJS `createStore` + `reconcile` for `<1ms` fine-grained streaming updates
 *   without unmounting parent cards, using `cn()`, `<Show>`, `<For>`, `<Dynamic>` (zero `classList`).
 * @consumers `packages/ui/src/features/genui/openui-library.tsx`, `GenUiBlock`, future `@openuidev/solid-lang`
 */
export {
  action,
  defineAction,
  defineComponent,
  defineFunction,
  defineLibrary,
  reactive,
} from './define';
export { OpenUiRenderer } from './OpenUiRenderer';
export type {
  DefineSolidComponentConfig,
  DefineSolidLibraryConfig,
  OpenUiActionPayload,
  OpenUiComponentRenderProps,
  OpenUiRendererProps,
  SolidComponentRenderer,
  SolidDefinedComponent,
  SolidLibrary,
} from './types';
