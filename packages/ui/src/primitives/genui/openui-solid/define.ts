/**
 * @primitive openui-solid defineComponent & defineLibrary
 * @invariants
 * - Wraps `@openuidev/lang-core`'s `defineComponent` and `createLibrary` with SolidJS renderer types.
 * - Zero application, feature, or domain imports; safe for standalone `@openuidev/solid-lang` extraction.
 * @consumers `openui-solid/index.ts`, `features/genui/openui-library.tsx`, `openui-solid.test.tsx`
 */
import {
  action,
  defineComponent as coreDefineComponent,
  createLibrary,
  type DefinedAction,
  defineAction,
  defineFunction,
} from '@openuidev/lang-core';
import { reactive } from '@openuidev/lang-core/runtime';
import type { z } from 'zod';
import type {
  DefineSolidComponentConfig,
  DefineSolidLibraryConfig,
  SolidComponentRenderer,
  SolidDefinedComponent,
  SolidLibrary,
} from './types';

/**
 * Defines a SolidJS component for an OpenUI Lang library, binding its Zod prop schema
 * (positional argument order) and prompt metadata to a SolidJS renderer function.
 */
export function defineComponent<T extends z.ZodObject<z.ZodRawShape>>(
  config: DefineSolidComponentConfig<T>,
): SolidDefinedComponent<T> {
  return coreDefineComponent<T, SolidComponentRenderer<z.infer<T>>>({
    name: config.name,
    props: config.props,
    description: config.description,
    component: config.component,
  });
}

/**
 * Defines a SolidJS OpenUI component library with schema generation, prompt metadata,
 * and optional root component enforcement.
 */
export function defineLibrary(config: DefineSolidLibraryConfig): SolidLibrary {
  return createLibrary<SolidComponentRenderer<any>, DefinedAction<any, string>>({
    components: [...config.components],
    ...(config.root !== undefined ? { root: config.root } : {}),
    ...(config.id !== undefined ? { id: config.id } : {}),
    ...(config.componentGroups !== undefined ? { componentGroups: config.componentGroups } : {}),
    ...(config.functions !== undefined ? { functions: config.functions } : {}),
    ...(config.actions !== undefined ? { actions: config.actions } : {}),
  });
}

export { action, defineAction, defineFunction, reactive };
