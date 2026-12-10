import type { JSX } from '@solidjs/web';
import { createMemo, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';

/** Billing shape rendered by {@link UsageMeter}. */
export type UsageMeterBilling = 'quota' | 'credit' | 'unbounded';

/** Semantic fill tone for meter arcs, progress bars, and sparkbars. */
export type UsageMeterTone = 'success' | 'warning' | 'error' | 'info';

/** Preset square footprint for {@link UsageMeter}. */
export type UsageMeterSize = 'sm' | 'md' | 'lg';

const VIEW_CENTER = 18;
const OUTER_RADIUS = 16.0;
const OUTER_CIRCUMFERENCE = 2 * Math.PI * OUTER_RADIUS;
const OUTER_STROKE = 2.0;

const COMPACT_INNER_RADIUS = 11.6;
const DEFAULT_INNER_RADIUS = 14.0;
const COMPACT_INNER_STROKE = 2.2;
const DEFAULT_INNER_STROKE = 2.6;

const SHORT_SWEEP_DEG = 92;
const SPLIT_WEEKLY_SWEEP_DEG = 212;
const SINGLE_WEEKLY_SWEEP_DEG = 264;

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number): [number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function buildArcPath(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
  sweepFlag: 0 | 1,
): string {
  const [x1, y1] = polarToCartesian(cx, cy, r, startDeg);
  const [x2, y2] = polarToCartesian(cx, cy, r, endDeg);
  const sweep = sweepFlag === 1 ? (endDeg - startDeg + 360) % 360 : (startDeg - endDeg + 360) % 360;
  const largeArcFlag = sweep > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArcFlag} ${sweepFlag} ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function arcLengthForDeg(r: number, deg: number): number {
  return 2 * Math.PI * r * (deg / 360);
}

function strokeOffset(totalLength: number, pctLeft: number): string {
  return (totalLength * (1 - clampPct(pctLeft) / 100)).toFixed(2);
}

/**
 * Maps a remaining-capacity percentage (`0–100`) to a semantic tone:
 * - `>= 50%` → `'success'` (green)
 * - `21–49%` → `'warning'` (yellow)
 * - `<= 20%` → `'error'` (red)
 */
export function usageMeterTone(pctLeft: number): 'success' | 'warning' | 'error' {
  const clamped = clampPct(pctLeft);
  if (clamped <= 20) return 'error';
  if (clamped < 50) return 'warning';
  return 'success';
}

export interface UsageMeterOverflowInput {
  readonly billing?: UsageMeterBilling;
  readonly shortPctLeft?: number | null;
  readonly weeklyPctLeft?: number;
  /** Remaining prepaid credit percentage (`0–100`) in `'credit'` billing mode; falls back to `weeklyPctLeft` if omitted. */
  readonly creditPctLeft?: number;
  readonly monthlyPctLeft?: number | null;
  readonly overflowEnabled?: boolean;
}

/**
 * Determines whether pay-as-you-go / overflow billing is actively engaged:
 * - `'unbounded'`: always active (blue dashed ring).
 * - `'credit'` + `overflowEnabled`: active once prepaid credit hits `0%`.
 * - `'quota'` + `overflowEnabled`: if a monthly limit exists, waits until monthly hits `0%`;
 *   otherwise activates when weekly (or short) hits `0%`.
 */
export function isUsageMeterOverflowActive(input: UsageMeterOverflowInput): boolean {
  const billing = input.billing ?? 'quota';
  if (billing === 'unbounded') return true;
  if (!input.overflowEnabled) return false;
  if (billing === 'credit') {
    return clampPct(input.creditPctLeft ?? input.weeklyPctLeft ?? 0) <= 0;
  }
  if (input.monthlyPctLeft != null) {
    return clampPct(input.monthlyPctLeft) <= 0;
  }
  const weeklyEmpty = clampPct(input.weeklyPctLeft ?? 0) <= 0;
  const shortEmpty = input.shortPctLeft != null && clampPct(input.shortPctLeft) <= 0;
  return weeklyEmpty || shortEmpty;
}

/** Props for {@link UsageMeter}. */
export interface UsageMeterProps {
  /** Billing model: `'quota'` (split/weekly/monthly arcs), `'credit'` (full prepaid ring), or `'unbounded'` (blue dashed pay-as-you-go ring). */
  readonly billing?: UsageMeterBilling;
  /** Remaining percentage (`0–100`) for the shorter limit (e.g. 5-hour). Omit or pass `null` to remove the top arc cleanly. */
  readonly shortPctLeft?: number | null;
  /** Remaining percentage (`0–100`) for the primary/weekly limit in `'quota'` mode (also accepted as a fallback in `'credit'` mode). */
  readonly weeklyPctLeft?: number;
  /** Remaining percentage (`0–100`) for the prepaid credit balance in `'credit'` mode. */
  readonly creditPctLeft?: number;
  /** Optional remaining percentage (`0–100`) for a monthly limit rendered as a concentric outer ring. */
  readonly monthlyPctLeft?: number | null;
  /** When `true`, depleting the active cap (monthly if present, otherwise weekly/credit) morphs the outer ring into a blue dashed overflow ring. */
  readonly overflowEnabled?: boolean;
  /** Dead-center slot (e.g. provider logo mark), centered via CSS flex overlay with zero SVG transform-origin shift. */
  readonly center?: JSX.Element;
  /** Visual size preset (`'sm'` = 26px, `'md'` = 36px default, `'lg'` = 44px). */
  readonly size?: UsageMeterSize;
  readonly class?: string;
}

/**
 * @primitive UsageMeter
 * @invariants
 * - Domain-free multi-ring radial capacity meter: supports split-arc (short + weekly), weekly-only (no top arc), concentric monthly outer ring, prepaid credit ring, unbounded pay-as-you-go blue dashed ring, and live solid-to-blue-dashed overflow morph.
 * - Independent per-arc 4-color semantic scale driven purely by CSS tokens (`--ura-status-success-fg` >= 50%, `--ura-safety-warning-fg` 21–49%, `--ura-safety-error-fg` <= 20%, `--ura-status-info-fg` for unbounded/overflow dashed rings).
 * - Center slot is positioned via an absolute flexbox overlay (`inset: 0`) so logos sit mathematically dead-center regardless of outer-ring scale or viewBox transforms.
 * - Pure visual primitive (`aria-hidden="true"` on SVG and center slot); interactive wrappers supply accessible labels and states.
 * - Zero `features/*`, `adapters/*`, or domain schema imports.
 * @consumers `features/usage/UsageLimitRings.tsx`, account quota cards, provider billing summary widgets
 */
export function UsageMeter(props: UsageMeterProps): JSX.Element {
  const billing = (): UsageMeterBilling => props.billing ?? 'quota';
  const size = (): UsageMeterSize => props.size ?? 'md';
  const hasShort = (): boolean => billing() === 'quota' && props.shortPctLeft != null;
  const hasMonthly = (): boolean => billing() === 'quota' && props.monthlyPctLeft != null;

  const overflowActive = createMemo(() =>
    isUsageMeterOverflowActive({
      billing: billing(),
      shortPctLeft: props.shortPctLeft,
      weeklyPctLeft: props.weeklyPctLeft,
      creditPctLeft: props.creditPctLeft,
      monthlyPctLeft: props.monthlyPctLeft,
      overflowEnabled: props.overflowEnabled,
    }),
  );

  const hasOuterSlot = createMemo(() => {
    const mode = billing();
    if (mode === 'unbounded') return false;
    if (mode === 'credit') return overflowActive();
    return hasMonthly() || overflowActive();
  });

  const showOuterSolid = createMemo(
    () =>
      billing() === 'quota' &&
      hasMonthly() &&
      !(props.overflowEnabled && clampPct(props.monthlyPctLeft ?? 0) <= 0),
  );

  const showOuterDashed = createMemo(() => billing() !== 'unbounded' && overflowActive());

  const innerRadius = (): number => (hasOuterSlot() ? COMPACT_INNER_RADIUS : DEFAULT_INNER_RADIUS);
  const innerStroke = (): number => (hasOuterSlot() ? COMPACT_INNER_STROKE : DEFAULT_INNER_STROKE);

  const shortPct = (): number => clampPct(props.shortPctLeft ?? 0);
  const weeklyPct = (): number => clampPct(props.weeklyPctLeft ?? 0);
  const creditPct = (): number => clampPct(props.creditPctLeft ?? props.weeklyPctLeft ?? 0);
  const monthlyPct = (): number => clampPct(props.monthlyPctLeft ?? 0);

  const shortPath = createMemo(() =>
    buildArcPath(VIEW_CENTER, VIEW_CENTER, innerRadius(), -136, -44, 1),
  );
  const shortLength = createMemo(() => arcLengthForDeg(innerRadius(), SHORT_SWEEP_DEG));

  const splitWeeklyPath = createMemo(() =>
    buildArcPath(VIEW_CENTER, VIEW_CENTER, innerRadius(), 196, -16, 0),
  );
  const splitWeeklyLength = createMemo(() =>
    arcLengthForDeg(innerRadius(), SPLIT_WEEKLY_SWEEP_DEG),
  );

  const singleWeeklyPath = createMemo(() =>
    buildArcPath(VIEW_CENTER, VIEW_CENTER, innerRadius(), 222, -42, 0),
  );
  const singleWeeklyLength = createMemo(() =>
    arcLengthForDeg(innerRadius(), SINGLE_WEEKLY_SWEEP_DEG),
  );

  const creditCircumference = createMemo(() => 2 * Math.PI * innerRadius());

  return (
    <span
      class={cn('ura-usage-meter', props.class)}
      data-size={size()}
      data-billing={billing()}
      data-overflow-active={overflowActive() ? 'true' : 'false'}
      data-has-outer={hasOuterSlot() ? 'true' : 'false'}
    >
      <svg
        viewBox="0 0 36 36"
        class="ura-usage-meter-svg"
        shape-rendering="geometricPrecision"
        aria-hidden="true"
      >
        {/* Layer 1: Outer solid monthly ring */}
        <g
          class="ura-usage-meter-layer"
          data-layer="outer-solid"
          data-active={showOuterSolid() ? 'true' : 'false'}
        >
          <circle
            cx={VIEW_CENTER}
            cy={VIEW_CENTER}
            r={OUTER_RADIUS}
            fill="none"
            class="ura-usage-meter-track"
            stroke-width={OUTER_STROKE}
          />
          <circle
            cx={VIEW_CENTER}
            cy={VIEW_CENTER}
            r={OUTER_RADIUS}
            fill="none"
            class="ura-usage-meter-stroke"
            data-arc="monthly"
            data-tone={usageMeterTone(monthlyPct())}
            stroke-width={OUTER_STROKE}
            stroke-linecap="round"
            stroke-dasharray={OUTER_CIRCUMFERENCE.toFixed(2)}
            stroke-dashoffset={strokeOffset(OUTER_CIRCUMFERENCE, monthlyPct())}
            opacity={monthlyPct() > 0 ? 1 : 0}
            transform="rotate(-90 18 18)"
          />
        </g>

        {/* Layer 2: Outer blue dashed overflow ring (morphs in when monthly/quota/credit hits 0%) */}
        <g
          class="ura-usage-meter-layer ura-usage-meter-overflow-layer"
          data-layer="outer-dashed"
          data-active={showOuterDashed() ? 'true' : 'false'}
        >
          <circle
            cx={VIEW_CENTER}
            cy={VIEW_CENTER}
            r={OUTER_RADIUS}
            fill="none"
            class="ura-usage-meter-stroke ura-usage-meter-dash"
            data-arc="overflow"
            data-tone="info"
            stroke-width={OUTER_STROKE}
            stroke-linecap="round"
            stroke-dasharray="2.8 3.6"
          />
        </g>

        {/* Layer 3: Inner primary ring / arcs */}
        <g data-layer="inner">
          <Show when={billing() === 'unbounded'}>
            <circle
              cx={VIEW_CENTER}
              cy={VIEW_CENTER}
              r={DEFAULT_INNER_RADIUS}
              fill="none"
              class="ura-usage-meter-stroke ura-usage-meter-dash"
              data-arc="unbounded"
              data-tone="info"
              stroke-width={COMPACT_INNER_STROKE}
              stroke-linecap="round"
              stroke-dasharray="2.9 3.8"
            />
          </Show>

          <Show when={billing() === 'credit'}>
            <circle
              cx={VIEW_CENTER}
              cy={VIEW_CENTER}
              r={innerRadius()}
              fill="none"
              class="ura-usage-meter-track"
              stroke-width={innerStroke()}
            />
            <circle
              cx={VIEW_CENTER}
              cy={VIEW_CENTER}
              r={innerRadius()}
              fill="none"
              class="ura-usage-meter-stroke"
              data-arc="credit"
              data-tone={usageMeterTone(creditPct())}
              stroke-width={innerStroke()}
              stroke-linecap="round"
              stroke-dasharray={creditCircumference().toFixed(2)}
              stroke-dashoffset={strokeOffset(creditCircumference(), creditPct())}
              opacity={creditPct() > 0 ? 1 : 0}
              transform="rotate(-90 18 18)"
            />
          </Show>

          <Show when={billing() === 'quota' && hasShort()}>
            <path
              d={shortPath()}
              fill="none"
              class="ura-usage-meter-track"
              stroke-width={innerStroke()}
              stroke-linecap="round"
            />
            <path
              d={shortPath()}
              fill="none"
              class="ura-usage-meter-stroke"
              data-arc="short"
              data-tone={usageMeterTone(shortPct())}
              stroke-width={innerStroke()}
              stroke-linecap="round"
              stroke-dasharray={shortLength().toFixed(2)}
              stroke-dashoffset={strokeOffset(shortLength(), shortPct())}
              opacity={shortPct() > 0 ? 1 : 0}
            />
            <path
              d={splitWeeklyPath()}
              fill="none"
              class="ura-usage-meter-track"
              stroke-width={innerStroke()}
              stroke-linecap="round"
            />
            <path
              d={splitWeeklyPath()}
              fill="none"
              class="ura-usage-meter-stroke"
              data-arc="weekly"
              data-tone={usageMeterTone(weeklyPct())}
              stroke-width={innerStroke()}
              stroke-linecap="round"
              stroke-dasharray={splitWeeklyLength().toFixed(2)}
              stroke-dashoffset={strokeOffset(splitWeeklyLength(), weeklyPct())}
              opacity={weeklyPct() > 0 ? 1 : 0}
            />
          </Show>

          <Show when={billing() === 'quota' && !hasShort()}>
            <path
              d={singleWeeklyPath()}
              fill="none"
              class="ura-usage-meter-track"
              stroke-width={innerStroke()}
              stroke-linecap="round"
            />
            <path
              d={singleWeeklyPath()}
              fill="none"
              class="ura-usage-meter-stroke"
              data-arc="weekly"
              data-tone={usageMeterTone(weeklyPct())}
              stroke-width={innerStroke()}
              stroke-linecap="round"
              stroke-dasharray={singleWeeklyLength().toFixed(2)}
              stroke-dashoffset={strokeOffset(singleWeeklyLength(), weeklyPct())}
              opacity={weeklyPct() > 0 ? 1 : 0}
            />
          </Show>
        </g>
      </svg>

      <Show when={props.center}>
        <span
          class="ura-usage-meter-center"
          data-compact={hasOuterSlot() ? 'true' : 'false'}
          aria-hidden="true"
        >
          {props.center}
        </span>
      </Show>
    </span>
  );
}

/** Props for {@link UsageMeterIcon}. */
export interface UsageMeterIconProps {
  /** Bundled SVG asset URL rendered as a native SVG image (`mode="image"`) or tinted CSS mask (`mode="mask"`). */
  readonly src: string;
  /** `'mask'` (default) renders a monochrome CSS mask tinted by `tint`/`currentColor`; `'image'` renders a full-color SVG `<img>` at native DPR. */
  readonly mode?: 'mask' | 'image';
  /** Optional CSS color / token tint for `mode="mask"` (defaults to `currentColor`). */
  readonly tint?: string;
  /** `'meter'` fits inside the radial center; `'well'` fits inside a 22px popover brand well. */
  readonly placement?: 'meter' | 'well';
  readonly class?: string;
}

/**
 * @primitive UsageMeterIcon
 * @invariants
 * - Generic SVG icon glyph used inside {@link UsageMeter}'s dead-center slot or a popover brand well.
 * - Supports native full-color SVG images (`mode="image"`) and monochrome CSS masks (`mode="mask"` with `--ura-usage-icon-tint` / `currentColor`).
 * - Zero `features/*`, `adapters/*`, or domain schema imports.
 * @consumers `features/usage/UsageLimitRings.tsx`, provider status cards
 */
export function UsageMeterIcon(props: UsageMeterIconProps): JSX.Element {
  return (
    <Show
      when={props.mode === 'image'}
      fallback={
        <span
          class={cn('ura-usage-meter-icon', props.class)}
          data-placement={props.placement ?? 'meter'}
          aria-hidden="true"
          style={{
            '--ura-usage-icon-src': `url("${props.src}")`,
            ...(props.tint ? { '--ura-usage-icon-tint': props.tint } : {}),
          }}
        />
      }
    >
      <img
        src={props.src}
        alt=""
        draggable={false}
        class={cn('ura-usage-meter-icon-img', props.class)}
        data-placement={props.placement ?? 'meter'}
        aria-hidden="true"
      />
    </Show>
  );
}

/** Props for {@link UsageMeterBar}. */
export interface UsageMeterBarProps {
  /** Remaining capacity percentage (`0–100`). */
  readonly pctLeft: number;
  /** Optional explicit semantic tone override; defaults to {@link usageMeterTone}`(pctLeft)`. */
  readonly tone?: UsageMeterTone;
  /** Whether to display subtle `20%` and `50%` threshold notches on the track (default `true`). */
  readonly showThresholds?: boolean;
  readonly class?: string;
}

/**
 * @primitive UsageMeterBar
 * @invariants
 * - Slim `5px` horizontal capacity bar with optional `20%` (red) and `50%` (yellow) threshold ticks and semantic color fill.
 * - Keeps width CSS variable assignment inside the primitive so feature consumers never pass inline `style` props.
 * - Zero `features/*`, `adapters/*`, or domain schema imports.
 * @consumers `features/usage/UsageLimitRings.tsx`, quota breakdown cards
 */
export function UsageMeterBar(props: UsageMeterBarProps): JSX.Element {
  const clamped = (): number => clampPct(props.pctLeft);
  const resolvedTone = (): UsageMeterTone => props.tone ?? usageMeterTone(clamped());
  const showNotches = (): boolean => props.showThresholds !== false;

  return (
    <div
      class={cn('ura-usage-bar-track', props.class)}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped())}
    >
      <div
        class="ura-usage-bar-fill"
        data-tone={resolvedTone()}
        style={{ '--ura-usage-pct': `${clamped()}%` }}
      />
      <Show when={showNotches()}>
        <span class="ura-usage-bar-notch ura-usage-bar-notch-20" aria-hidden="true" />
        <span class="ura-usage-bar-notch ura-usage-bar-notch-50" aria-hidden="true" />
      </Show>
    </div>
  );
}

/** Props for {@link UsageMeterSparkbar}. */
export interface UsageMeterSparkbarProps {
  /** Relative series values (e.g. 7-day daily API spend) normalized against the series maximum. */
  readonly values: readonly number[];
  /** Optional bar tone (defaults to `'info'` for pay-as-you-go velocity). */
  readonly tone?: UsageMeterTone;
  readonly class?: string;
}

/**
 * @primitive UsageMeterSparkbar
 * @invariants
 * - Compact vertical bar series normalizing arbitrary non-negative numbers to `16%–100%` bar heights, highlighting the latest sample.
 * - Keeps bar height CSS variable assignment inside the primitive so feature consumers never pass inline `style` props.
 * - Zero `features/*`, `adapters/*`, or domain schema imports.
 * @consumers `features/usage/UsageLimitRings.tsx`, API spend telemetry widgets
 */
export function UsageMeterSparkbar(props: UsageMeterSparkbarProps): JSX.Element {
  const maxVal = createMemo(() => Math.max(1, ...props.values));
  const tone = (): UsageMeterTone => props.tone ?? 'info';

  return (
    <div class={cn('ura-usage-sparkbar', props.class)} aria-hidden="true">
      <For each={props.values}>
        {(val, idx) => {
          const pct = Math.max(16, Math.round((Math.max(0, val) / maxVal()) * 100));
          const isCurrent = () => idx() === props.values.length - 1;
          return (
            <span
              class="ura-usage-sparkbar-col"
              data-tone={tone()}
              data-current={isCurrent() ? 'true' : 'false'}
              style={{ '--ura-usage-bar-h': `${pct}%` }}
            />
          );
        }}
      </For>
    </div>
  );
}
