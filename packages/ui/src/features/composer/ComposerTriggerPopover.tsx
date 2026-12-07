import { For, type JSX, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { CatalogKey } from '../../i18n/types';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import type { MentionCandidate, MentionPrefix } from '../../registries/mentionRegistry';
import { formatTokenBadge } from './trigger-controller';

export interface ComposerTriggerPopoverProps {
  readonly open: boolean;
  readonly prefix: MentionPrefix | null;
  readonly candidates: readonly MentionCandidate[];
  readonly activeIndex: number;
  readonly anchorEl: () => HTMLElement | undefined;
  readonly onHover: (index: number) => void;
  readonly onPick: (candidate: MentionCandidate) => void;
  readonly onClose: () => void;
}

/** `id` of the trigger listbox (for the textarea's `aria-controls`). */
export const TRIGGER_MENU_ID = 'ura-cmp-trigger-menu';

/** `id` of the option row at `index` (for `aria-activedescendant`). */
export function triggerOptionId(index: number): string {
  return `${TRIGGER_MENU_ID}-opt-${String(index)}`;
}

/** i18n heading for each trigger prefix. */
export const PREFIX_GROUP_KEY: Readonly<Record<MentionPrefix, CatalogKey>> = {
  '@': 'composer.trigger.group.agents',
  '/': 'composer.trigger.group.commands',
  $: 'composer.trigger.group.skills',
  '#': 'composer.trigger.group.knowledge',
  '!': 'composer.trigger.group.workspace',
};

/**
 * @primitive ComposerTriggerPopover (feature view)
 * @invariants
 * - Pure view over `createComposerTriggerController`: an origin-blooming
 *   `<GlassPopover role="listbox" placement="up" />` anchored to the composer shell, `8px` rows
 *   (`.ura-slash-row`), prefix glyph tile, right-aligned detail and `[· 1.2k tok]` cost badge.
 * - Focus never leaves the textarea: rows are `role="option"` and pick on pointer-down; the
 *   composer owns query, active index and keys. Disabled rows (no provider yet) list as hints.
 * - Zero layout chrome of its own (glass, portal, backdrop and scroll live in primitives).
 * @consumers `<Composer />`, `packages/ui/test/composer-triggers.test.tsx`
 */
export function ComposerTriggerPopover(props: ComposerTriggerPopoverProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <GlassPopover
      id={TRIGGER_MENU_ID}
      open={props.open}
      onClose={props.onClose}
      role="listbox"
      ariaLabel={t('composer.trigger.label')}
      placement="up"
      align="start"
      originBloom
      shadow
      width="md"
      anchorEl={props.anchorEl}
    >
      <div class="ura-cmp-trigger-menu" data-trigger-menu={props.prefix ?? ''}>
        <Show when={props.prefix}>
          {(prefix) => (
            <div class="ura-slash-group" aria-hidden="true">
              {t(PREFIX_GROUP_KEY[prefix()])}
            </div>
          )}
        </Show>
        <div class="ura-cmp-trigger-list">
          <For each={props.candidates}>
            {(candidate, index) => (
              <div
                id={triggerOptionId(index())}
                role="option"
                tabIndex={-1}
                class="ura-slash-row"
                aria-selected={index() === props.activeIndex}
                aria-disabled={candidate.disabled === true}
                data-trigger-ref={candidate.ref}
                onPointerEnter={() => props.onHover(index())}
                onPointerDown={(event) => {
                  event.preventDefault();
                  if (!candidate.disabled) props.onPick(candidate);
                }}
              >
                <span
                  class="ura-slash-glyph"
                  data-tone={candidate.scope ? 'accent' : 'neutral'}
                  aria-hidden="true"
                >
                  {candidate.prefix}
                </span>
                <span class="ura-slash-command">{candidate.ref}</span>
                <Show
                  when={candidate.disabled}
                  fallback={
                    <Show when={candidate.detail}>
                      {(detail) => <span class="ura-slash-description">{detail()}</span>}
                    </Show>
                  }
                >
                  <span class="ura-slash-description">{t('composer.trigger.unavailable')}</span>
                </Show>
                <Show when={candidate.estimatedTokens}>
                  {(tokens) => (
                    <span class="ura-cmp-token-badge">
                      {t('composer.trigger.tokens', { count: formatTokenBadge(tokens()) })}
                    </span>
                  )}
                </Show>
              </div>
            )}
          </For>
        </div>
        <div class="ura-slash-keys" aria-hidden="true">
          <span>
            <kbd>↑↓</kbd>
            {t('slash.kb.select')}
          </span>
          <span>
            <kbd>↵</kbd>
            {t('composer.trigger.kb.insert')}
          </span>
          <span>
            <kbd>Esc</kbd>
            {t('slash.kb.close')}
          </span>
        </div>
      </div>
    </GlassPopover>
  );
}
