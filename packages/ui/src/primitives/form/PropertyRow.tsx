import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import { createUniqueId, Show } from 'solid-js';
import { Info } from '../icon';

/** Props for {@link PropertyGroup}. */
export interface PropertyGroupProps {
  readonly label: JSX.Element;
  /** Optional explanatory tooltip rendered via an `(i)` info trigger beside the group label. */
  readonly info?: string;
  /** Optional trailing actions on the group heading line (e.g. "Import theme file"). */
  readonly actions?: JSX.Element;
  /** Drops the bordered card around the children, for content that brings its own surfaces (card grids). */
  readonly bare?: boolean;
  /** Keeps the heading inside the surface, with roomy stacked fields rather than divided settings rows. */
  readonly inset?: boolean;
  /** `rows` (default): hairline-divided inline rows; `grid`: two-column stacked field grid inside one card. */
  readonly layout?: 'rows' | 'grid';
  readonly children: JSX.Element;
}

/** Props for {@link PropertyRow}. */
export interface PropertyRowProps {
  readonly label: JSX.Element;
  readonly description?: JSX.Element;
  /** Optional explanatory tooltip rendered via an inline `(i)` info trigger beside the label. */
  readonly info?: string;
  /** Search anchor: `<IndexTabsHost />` scrolls to, flashes and focuses `[data-setting-id]`. */
  readonly settingId?: string;
  /** `inline` (default): label left, control right. `stacked`: control below, full width. */
  readonly layout?: 'inline' | 'stacked';
  /** Element to render; li when the rows sit in an ordered/unordered list. Defaults to div. */
  readonly as?: 'div' | 'li';
  /** Optional visual before the label (e.g. a thumbnail); decorative unless `leadingInteractive` is true. */
  readonly leading?: JSX.Element;
  /** When true, omits `aria-hidden="true"` on the leading wrapper so an interactive button stays accessible. */
  readonly leadingInteractive?: boolean;
  /** Softens the row visually when its setting is currently superseded (e.g. inherited). */
  readonly disabled?: boolean;
  readonly children: JSX.Element;
}

/** Props for {@link PropertyIdentity}. */
export interface PropertyIdentityProps {
  /** Glyph or interactive button shown in a 36px `12px`-radius tile. */
  readonly icon: JSX.Element;
  /** When true, keeps the icon slot exposed to assistive technology (e.g. an interactive avatar button). */
  readonly iconInteractive?: boolean;
  readonly title: JSX.Element;
  /** One muted line under the title (e.g. `harness · model · workspace`). */
  readonly meta?: JSX.Element;
  /** Trailing actions (e.g. Delete, an enable switch). */
  readonly children?: JSX.Element;
}

/**
 * @primitive PropertyIdentity
 * @invariants
 * - Flush header row above a detail's `<PropertyGroup />`s: icon tile, heading-size title, one meta
 *   line, trailing actions. Built on `<PropertyRow leading>`; no card, border or own surface.
 * - Zero `features/*` imports.
 * @consumers `SubagentsSettingsPanel` role/overview details; intended for `ProvidersPanel` and
 *   other `<ListDetailHost />` details
 */
export function PropertyIdentity(props: PropertyIdentityProps): JSX.Element {
  return (
    <div class="ura-prop-identity">
      <PropertyRow
        leading={<span class="ura-prop-identity-tile">{props.icon}</span>}
        leadingInteractive={props.iconInteractive}
        label={props.title}
        description={props.meta}
      >
        {props.children}
      </PropertyRow>
    </div>
  );
}

/**
 * @primitive PropertyGroup
 * @invariants
 * - A titled group of `<PropertyRow />`s: sentence-case group label in the UI face (with optional trailing actions) over one
 *   bordered card (`1px --ura-border-subtle`, `--ura-radius-group`, `--ura-bg-surface`) whose rows are separated by
 *   hairlines (or arranged in a two-column `grid` when `layout="grid"`). No further nested surfaces. `bare` drops
 *   the card for children that bring their own surfaces (e.g. an `<ActionCardGrid />`), keeping the label and
 *   actions line. `inset` brings the heading inside the surface and spaces stacked fields without hairline dividers;
 *   `bare` and `inset` are mutually exclusive.
 * - `info` renders the same `(i)` trigger as `PropertyRow.info`, beside (not inside) the `<h3>` so the
 *   group's accessible name stays the label alone.
 * - Zero `features/*` imports.
 * @consumers Settings hub sections (`AppearancePanel`, `BrowserSettingsPanel`, …), `SubagentsSettingsPanel`
 *   (Tools heading `info`), future Inspector/preferences UIs
 */
export function PropertyGroup(props: PropertyGroupProps): JSX.Element {
  const id = createUniqueId();
  return (
    <section
      class="ura-prop-group"
      data-inset={props.inset && !props.bare ? 'true' : undefined}
      aria-labelledby={`ura-prop-group-${id}`}
    >
      <div class="ura-prop-group-head">
        <div class="ura-prop-group-title">
          <h3 id={`ura-prop-group-${id}`} class="ura-prop-group-label">
            {props.label}
          </h3>
          <Show when={props.info}>{(info) => <InfoTrigger text={info()} />}</Show>
        </div>
        <Show when={props.actions}>
          <div class="ura-prop-group-actions">{props.actions}</div>
        </Show>
      </div>
      <div
        class="ura-prop-rows"
        data-bare={props.bare ? 'true' : undefined}
        data-layout={!props.bare && props.layout === 'grid' ? 'grid' : undefined}
      >
        {props.children}
      </div>
    </section>
  );
}

/**
 * @primitive PropertyRow
 * @invariants
 * - One setting: label (and optional description / `(i)` info tooltip) on the left, its control on the right;
 *   `stacked` puts a wide control (text field, list) below the label. Rows are `8px`-radius list rows, never pills or cards.
 * - `settingId` becomes `data-setting-id`, the anchor search uses to reveal and focus the control.
 * - `as="li"` renders the row as a list item, for rows inside a list (`.ura-prop-list`); `leading` adds a
 *   decorative visual before the label.
 * - Zero `features/*` imports.
 * @consumers Settings hub sections, future Inspector/preferences UIs
 */
export function PropertyRow(props: PropertyRowProps): JSX.Element {
  return (
    <Dynamic
      component={props.as ?? 'div'}
      class="ura-prop-row"
      data-layout={props.layout ?? 'inline'}
      data-disabled={props.disabled ? 'true' : undefined}
      data-setting-id={props.settingId}
    >
      <Show when={props.leading}>
        <div
          class="ura-prop-row-leading"
          aria-hidden={props.leadingInteractive ? undefined : 'true'}
        >
          {props.leading}
        </div>
      </Show>
      <div class="ura-prop-row-text">
        <div class="ura-prop-row-label">
          <span>{props.label}</span>
          <Show when={props.info}>{(info) => <InfoTrigger text={info()} />}</Show>
        </div>
        <Show when={props.description}>
          <div class="ura-prop-row-description">{props.description}</div>
        </Show>
      </div>
      <div class="ura-prop-row-control">{props.children}</div>
    </Dynamic>
  );
}

/** The `(i)` hint shared by `PropertyRow.info` and `PropertyGroup.info`; text shows via the global glass tooltip. */
function InfoTrigger(props: { readonly text: string }): JSX.Element {
  return (
    <button
      type="button"
      class="ura-prop-row-info-btn"
      aria-label={props.text}
      data-tooltip={props.text}
    >
      <Info class="ura-prop-row-info-icon stroke-icon" aria-hidden="true" />
    </button>
  );
}
