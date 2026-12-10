import type { JSX } from '@solidjs/web';
import { UNIVERSAL_BARE_INPUT_CLASS } from '../../components/primitives/shared';

/** Closed domain-free recipes for {@link UnstyledInput}. */
export type UnstyledInputVariant = 'bare-inline' | 'bare-numeric';

const VARIANT_CLASS: Readonly<Record<UnstyledInputVariant, string>> = {
  'bare-inline': `ura-browser-address-input ${UNIVERSAL_BARE_INPUT_CLASS}`,
  'bare-numeric': `ura-emulation-dimension ${UNIVERSAL_BARE_INPUT_CLASS}`,
};

/** Props for {@link UnstyledInput}: any native input attribute, a recipe name and a ref callback. */
export interface UnstyledInputProps extends JSX.InputHTMLAttributes<HTMLInputElement> {
  readonly variant?: UnstyledInputVariant;
  readonly ref?: (el: HTMLInputElement) => void;
}

/**
 * @primitive UnstyledInput
 * @invariants
 * - Native `<input>`; styling comes only from a closed `variant` recipe, so features never pass classes to it.
 * - Forwards every attribute, `ref` and event handler unchanged; the caller owns `type` and value semantics.
 * - Recipes are verbatim copies of the classes each feature used, so no visual change.
 * - Zero `features/*` or `adapters/*` imports.
 * @consumers `features/browser/BrowserToolbar.tsx`, `features/browser/FindBar.tsx`, `features/browser/DeviceEmulationBar.tsx`
 */
export function UnstyledInput(props: UnstyledInputProps): JSX.Element {
  return <input {...props} class={props.variant ? VARIANT_CLASS[props.variant] : undefined} />;
}
