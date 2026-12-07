import { For, type JSX } from 'solid-js';
import { Input } from '../../components/primitives/Input';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { isIMECompositionEvent } from '../../lib/ime';
import { PillButton } from '../../primitives/controls/PillButton';
import type { SlashCommandArgumentSpec } from '../../registries/slashCommandRegistry';

export interface ComposerArgumentsBarProps {
  /** Command token without `/` (e.g. `review:pr`). */
  readonly command: string;
  readonly specs: readonly SlashCommandArgumentSpec[];
  readonly values: Readonly<Record<string, string>>;
  readonly onChange: (name: string, value: string) => void;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
}

/** Required declared arguments that are still empty and have no non-empty default to fall back on. */
export function missingArgumentNames(
  specs: readonly SlashCommandArgumentSpec[],
  values: Readonly<Record<string, string>>,
): readonly string[] {
  return specs
    .filter((s) => s.required && !values[s.name]?.trim() && !s.default?.trim())
    .map((s) => s.name);
}

/**
 * Values to validate and run with: a cleared field falls back to its declared `default`, so an
 * emptied required field with a default never runs with `""`.
 */
export function applyArgumentDefaults(
  specs: readonly SlashCommandArgumentSpec[],
  values: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = { ...values };
  for (const spec of specs) {
    if (!out[spec.name]?.trim() && spec.default?.trim()) out[spec.name] = spec.default;
  }
  return out;
}

/** Initial values: each argument's `default`, else empty. */
export function initialArgumentValues(
  specs: readonly SlashCommandArgumentSpec[],
): Record<string, string> {
  return Object.fromEntries(specs.map((s) => [s.name, s.default ?? '']));
}

/**
 * @primitive ComposerArgumentsBar (feature view)
 * @invariants
 * - Inline `$ARGUMENTS` parameter bar shown above the composer text when a `/command` declares
 *   `argumentsSchema`: one `<Input />` per declared variable (defaults pre-filled, required marked).
 * - `Enter` runs once every required field is filled; `Esc` closes the bar without touching the
 *   draft. Built only from primitives (`<Input />`, `<PillButton />`); no raw controls or chrome.
 * - Flat `--ura-bg-elevated` surface, `12px` field radius, `--ura-ease-expo-out` reveal.
 * @consumers `<Composer />` (`SlashCommandRegistration.argumentsSchema`), `packages/ui/test/composer-triggers.test.tsx`
 */
export function ComposerArgumentsBar(props: ComposerArgumentsBarProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const missing = () => missingArgumentNames(props.specs, props.values);
  return (
    <fieldset
      class="ura-cmp-args-bar"
      aria-label={t('composer.args.label', { command: props.command })}
      data-arguments-bar={props.command}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          props.onCancel();
        } else if (
          event.key === 'Enter' &&
          !event.shiftKey &&
          // IME confirmation Enter is not a submit; Enter on Cancel/Run keeps its native action.
          !isIMECompositionEvent(event) &&
          (event.target as HTMLElement | null)?.tagName === 'INPUT'
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (missing().length === 0) props.onSubmit();
        }
      }}
    >
      <span class="ura-cmp-args-title">/{props.command}</span>
      <For each={props.specs}>
        {(spec) => (
          <div class="ura-cmp-args-field">
            <Input
              label={spec.name}
              value={props.values[spec.name] ?? ''}
              placeholder={spec.description ?? (spec.required ? t('composer.args.required') : '')}
              required={spec.required === true}
              autocomplete="off"
              spellcheck={false}
              onInput={(value) => props.onChange(spec.name, value)}
            />
          </div>
        )}
      </For>
      <PillButton variant="ghost" size="sm" onClick={() => props.onCancel()}>
        {t('composer.args.cancel')}
      </PillButton>
      <PillButton
        variant="primary"
        size="sm"
        disabled={missing().length > 0}
        onClick={() => props.onSubmit()}
      >
        {t('composer.args.run')}
      </PillButton>
    </fieldset>
  );
}
