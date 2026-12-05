import { type JSX, Show } from 'solid-js';
import { Button } from '../../components/primitives';
import type { SupportedLocale } from '../../i18n/types';

/** Props for {@link StickySaveBar}. */
export interface StickySaveBarProps {
  /** Whether the floating save bar is shown. */
  readonly visible: boolean;
  /** Short status copy on the left (e.g. "Unsaved changes"). */
  readonly label: string;
  readonly discardLabel: string;
  readonly saveLabel: string;
  readonly busy?: boolean;
  readonly saveDisabled?: boolean;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
  readonly locale?: SupportedLocale;
}

/**
 * @primitive StickySaveBar
 * @invariants
 * - Sticky bottom pill bar inside a scrolling form body (`position: sticky`, never `position: fixed; inset: 0`),
 *   keeping Discard and Save Changes reachable without stealing viewport layout or overlaying modals.
 * - Uses existing `<Button>` pill controls (`secondary` for Discard, `primary` for Save) and status indicator dot.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers Provider Configure and Custom Endpoint editor (`ProvidersPanel`, `CustomEndpoints`); planned
 *   Context & Cache and Extensions settings forms.
 */
export function StickySaveBar(props: StickySaveBarProps): JSX.Element {
  return (
    <Show when={props.visible}>
      <section class="ura-sticky-save-wrap" aria-label={props.label}>
        <div class="ura-sticky-save-bar">
          <span class="ura-sticky-save-status">
            <span class="ura-sticky-save-dot" aria-hidden="true" />
            <span class="ura-sticky-save-label">{props.label}</span>
          </span>
          <span class="ura-sticky-save-actions">
            <Button
              variant="secondary"
              size="sm"
              disabled={props.busy}
              locale={props.locale}
              onClick={props.onDiscard}
            >
              {props.discardLabel}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={props.busy || props.saveDisabled}
              locale={props.locale}
              onClick={props.onSave}
            >
              {props.saveLabel}
            </Button>
          </span>
        </div>
      </section>
    </Show>
  );
}
