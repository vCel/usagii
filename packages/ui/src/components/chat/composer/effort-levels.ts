import type { CatalogKey } from '../../../i18n/types';

/**
 * Reasoning effort levels, lowest to highest. Kept identical to the protocol's effort enum in
 * `@usagii/shared`; the composer integration reconciles the two unions.
 */
export const EFFORT_LEVEL_IDS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export type EffortLevelId = (typeof EFFORT_LEVEL_IDS)[number];

/** Highest slider index (the slider has `EFFORT_MAX_INDEX + 1` detents). */
export const EFFORT_MAX_INDEX = EFFORT_LEVEL_IDS.length - 1;

/**
 * Display metadata for one effort level.
 */
export interface EffortLevelMeta {
  readonly id: EffortLevelId;
  /** Full level name ("Medium"). */
  readonly labelKey: CatalogKey;
  /** Short tick label under the slider ("med"). */
  readonly tickKey: CatalogKey;
  /** Text colour class for the capsule and the popover title. */
  readonly toneClass: string;
  /** XHigh and Max animate an aurora fill with sparkles. */
  readonly sparkles: boolean;
}

export const EFFORT_LEVELS: readonly EffortLevelMeta[] = [
  {
    id: 'default',
    labelKey: 'chat.composer.effort.level.default',
    tickKey: 'chat.composer.effort.tick.default',
    toneClass: 'ura-cmp-tone-muted',
    sparkles: false,
  },
  {
    id: 'low',
    labelKey: 'chat.composer.effort.level.low',
    tickKey: 'chat.composer.effort.tick.low',
    toneClass: 'ura-cmp-tone-sky',
    sparkles: false,
  },
  {
    id: 'medium',
    labelKey: 'chat.composer.effort.level.medium',
    tickKey: 'chat.composer.effort.tick.medium',
    toneClass: 'ura-cmp-tone-emerald',
    sparkles: false,
  },
  {
    id: 'high',
    labelKey: 'chat.composer.effort.level.high',
    tickKey: 'chat.composer.effort.tick.high',
    toneClass: 'ura-cmp-tone-emerald',
    sparkles: false,
  },
  {
    id: 'xhigh',
    labelKey: 'chat.composer.effort.level.xhigh',
    tickKey: 'chat.composer.effort.tick.xhigh',
    toneClass: 'ura-cmp-tone-cyan',
    sparkles: true,
  },
  {
    id: 'max',
    labelKey: 'chat.composer.effort.level.max',
    tickKey: 'chat.composer.effort.tick.max',
    toneClass: 'ura-cmp-tone-sky',
    sparkles: true,
  },
];

/** Clamps any number to a valid integer slider index. */
export function clampEffortIndex(index: number): number {
  if (!Number.isFinite(index)) {
    return 0;
  }
  return Math.min(EFFORT_MAX_INDEX, Math.max(0, Math.round(index)));
}

/** Slider index of a level id (0 for an unknown id). */
export function effortIndexOf(id: EffortLevelId): number {
  return Math.max(0, EFFORT_LEVEL_IDS.indexOf(id));
}

/** Level id at a slider index (clamped). */
export function effortIdAt(index: number): EffortLevelId {
  return EFFORT_LEVEL_IDS[clampEffortIndex(index)] ?? 'default';
}

/** Metadata of a level id. */
export function effortMeta(id: EffortLevelId): EffortLevelMeta {
  return EFFORT_LEVELS[effortIndexOf(id)] ?? (EFFORT_LEVELS[0] as EffortLevelMeta);
}

/** The level Ctrl+T steps to: the next one, wrapping from Max back to Default. */
export function nextEffortLevel(id: EffortLevelId): EffortLevelId {
  const index = effortIndexOf(id);
  return effortIdAt(index >= EFFORT_MAX_INDEX ? 0 : index + 1);
}

// ---------------------------------------------------------------------------------------------
// Magnetic detents (pure math, unit-tested).
// ---------------------------------------------------------------------------------------------

/** Fraction of one step the pointer must travel past a detent before the thumb breaks away. */
export const MAGNET_BREAKAWAY = 0.56;
/** Largest offset (fraction of the whole track) the thumb leans toward the pointer. */
export const MAGNET_MAX_TUG = 0.046;
/** Largest width relative to the resting thumb diameter. */
export const MAGNET_MAX_WIDTH_RATIO = 1.25;

/**
 * Thumb state while dragging with magnetic detents.
 */
export interface MagneticDragState {
  /** Detent the thumb is attached to. */
  readonly index: number;
  /** Signed lean toward the pointer as a fraction of the track (|tug| <= MAGNET_MAX_TUG). */
  readonly tug: number;
  readonly widthRatio: number;
  /** True when this pointer position moved the thumb to another detent. */
  readonly snapped: boolean;
}

/** Converts a pointer x position to a 0..1 track fraction (0 for a zero-width rect). */
export function pctFromPointer(
  clientX: number,
  rect: { readonly left: number; readonly width: number },
  inset = 0,
): number {
  const usable = rect.width - inset * 2;
  if (!(usable > 0)) {
    return 0;
  }
  return Math.min(1, Math.max(0, (clientX - rect.left - inset) / usable));
}

/** Nearest detent index to a 0..1 track fraction (used for click-to-jump). */
export function nearestDetent(pct: number): number {
  return clampEffortIndex(pct * EFFORT_MAX_INDEX);
}

/**
 * Magnetic detent step: the thumb stays attached to `currentIndex`, leaning toward the pointer
 * (eased, at most MAGNET_MAX_TUG) and stretching, until the pointer is MAGNET_BREAKAWAY of a step
 * past the detent; then it snaps to the next detent in that direction (repeatedly, for fast drags).
 */
export function computeMagneticDrag(currentIndex: number, pointerPct: number): MagneticDragState {
  const step = 1 / EFFORT_MAX_INDEX;
  const threshold = MAGNET_BREAKAWAY * step;
  const pct = Math.min(1, Math.max(0, pointerPct));
  const start = clampEffortIndex(currentIndex);
  let index = start;

  for (let guard = 0; guard <= EFFORT_MAX_INDEX; guard += 1) {
    const delta = pct - index * step;
    if (delta >= threshold && index < EFFORT_MAX_INDEX) {
      index += 1;
    } else if (delta <= -threshold && index > 0) {
      index -= 1;
    } else {
      break;
    }
  }

  const delta = pct - index * step;
  const progress = Math.min(1, Math.abs(delta) / threshold);
  // Ease-out: strong initial resistance that gives way as the pointer nears breakaway.
  const eased = 1 - (1 - progress) * (1 - progress);
  const tug = Math.sign(delta) * eased * MAGNET_MAX_TUG;
  const snapped = index !== start;
  return {
    index,
    tug: tug === 0 ? 0 : tug,
    widthRatio: snapped ? 1 : 1 + (MAGNET_MAX_WIDTH_RATIO - 1) * eased,
    snapped,
  };
}
