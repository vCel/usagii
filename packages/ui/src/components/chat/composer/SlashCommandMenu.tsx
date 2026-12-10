import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { GlassPopover } from '../../../primitives/overlay/GlassPopover';
import type { SlashCommandMatch } from '../../../registries/slashCommandRegistry';
import { usePrimitiveTranslate } from '../../primitives/shared';

export interface SlashCommandMenuProps {
  readonly open: boolean;
  readonly matches: readonly SlashCommandMatch[];
  readonly activeIndex: number;
  readonly anchorEl: () => HTMLElement | undefined;
  readonly onHover: (index: number) => void;
  readonly onPick: (index: number) => void;
  readonly onClose: () => void;
}

/** `id` of the listbox (for the textarea's `aria-controls`). */
export const SLASH_MENU_ID = 'ura-slash-menu';
const MENU_ID = SLASH_MENU_ID;

/** `id` of the option row at `index` (for the textarea's `aria-activedescendant`). */
export function slashOptionId(index: number): string {
  return `${MENU_ID}-opt-${String(index)}`;
}

function highlighted(command: string, range: SlashCommandMatch['highlight']): JSX.Element {
  if (!range) return `/${command}`;
  const [start, end] = range;
  return (
    <>
      /{command.slice(0, start)}
      <mark>{command.slice(start, end)}</mark>
      {command.slice(end)}
    </>
  );
}

/**
 * Composer `/` command menu: a `<GlassPopover role="listbox" />` blooming up from the composer
 * (`placement="up"`, `originBloom`), grouped by registry group, with the matched part of each
 * command highlighted and a keyboard legend. Pure view: the composer owns the query, active index
 * and key handling; rows only report hover/pick. Disabled rows (hints) are shown but not pickable.
 */
export function SlashCommandMenu(props: SlashCommandMenuProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const showGroup = (index: number): boolean =>
    index === 0 ||
    props.matches[index - 1]?.entry.group.id !== props.matches[index]?.entry.group.id;

  return (
    <GlassPopover
      id={MENU_ID}
      open={props.open}
      onClose={props.onClose}
      role="listbox"
      ariaLabel={t('slash.menu.label')}
      placement="up"
      align="start"
      originBloom
      shadow
      anchorEl={props.anchorEl}
      class="ura-slash-menu"
    >
      <div data-slash-menu="true">
        <For each={props.matches}>
          {(match, index) => (
            <>
              <Show when={showGroup(index())}>
                <div class="ura-slash-group" aria-hidden="true">
                  {match.entry.group.label()}
                </div>
              </Show>
              {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex */}
              <div
                id={slashOptionId(index())}
                role="option"
                // Focus stays in the composer textarea; the listbox is driven by its arrow keys.
                tabindex={-1}
                class="ura-slash-row"
                aria-selected={index() === props.activeIndex ? 'true' : 'false'}
                aria-disabled={match.entry.disabled === true ? 'true' : 'false'}
                data-slash-command={match.entry.command}
                onPointerEnter={() => props.onHover(index())}
                // Keep focus in the textarea; pick on press for an instant response.
                onPointerDown={(event) => {
                  event.preventDefault();
                  if (!match.entry.disabled) props.onPick(index());
                }}
              >
                <span
                  class="ura-slash-glyph"
                  data-tone={match.entry.tone ?? 'neutral'}
                  aria-hidden="true"
                >
                  {match.entry.glyph ?? '/'}
                </span>
                <Show
                  when={!match.entry.disabled}
                  fallback={
                    <span class="ura-slash-description">{match.entry.description?.()}</span>
                  }
                >
                  <span class="ura-slash-command">
                    {highlighted(match.entry.command, match.highlight)}
                  </span>
                  <Show when={match.entry.detail?.() ?? match.entry.description?.()}>
                    {(text) => <span class="ura-slash-detail">{text()}</span>}
                  </Show>
                </Show>
              </div>
            </>
          )}
        </For>
        <div class="ura-slash-keys" aria-hidden="true">
          <span>
            <kbd>↑↓</kbd>
            {t('slash.kb.select')}
          </span>
          <span>
            <kbd>Tab</kbd>
            {t('slash.kb.complete')}
          </span>
          <span>
            <kbd>↵</kbd>
            {t('slash.kb.run')}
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
