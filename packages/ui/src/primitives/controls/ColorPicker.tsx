import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, untrack } from 'solid-js';
import { Button } from '../../components/primitives/Button';
import { Input } from '../../components/primitives/Input';
import { cn } from '../../lib/cn';
import { ChevronDown } from '../icon';
import { GlassPopover } from '../overlay/GlassPopover';

/** HSV triple with `h` in `[0, 360]` and `s`, `v` in `[0, 1]`. */
export interface HsvColor {
  readonly h: number;
  readonly s: number;
  readonly v: number;
}

/** Props for {@link ColorPicker}. */
export interface ColorPickerProps {
  /** Selected 6-digit hex color string (`#rrggbb`). */
  readonly value: string;
  /** Invoked with the newly selected `#rrggbb` hex string. */
  readonly onChange: (hex: string) => void;
  /** Disables opening the color picker popover. */
  readonly disabled?: boolean;
  /** Accessible label for the trigger button and color dialog. */
  readonly ariaLabel?: string;
  /** Optional layout classes merged onto the trigger button via `cn()`. */
  readonly class?: string;
}

const HEX6_RE = /^#[0-9a-fA-F]{6}$/;

/** Returns true when `raw` is a valid 6-digit `#rrggbb` hex color. */
export function isValidHexColor(raw: string): boolean {
  return HEX6_RE.test(raw.trim());
}

/** Converts an HSV color (`h: 0..360`, `s: 0..1`, `v: 0..1`) to lowercase `#rrggbb`. */
export function hsvToHex(h: number, s: number, v: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const val = Math.max(0, Math.min(1, v));
  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    r = c;
    g = x;
  } else if (hue < 120) {
    r = x;
    g = c;
  } else if (hue < 180) {
    g = c;
    b = x;
  } else if (hue < 240) {
    g = x;
    b = c;
  } else if (hue < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  const toByte = (n: number): string =>
    Math.round((n + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

/** Converts a `#rrggbb` hex color to HSV (`h: 0..360`, `s: 0..1`, `v: 0..1`). */
export function hexToHsv(hex: string): HsvColor {
  const clean = isValidHexColor(hex) ? hex.trim() : '#f5c451';
  const r = Number.parseInt(clean.slice(1, 3), 16) / 255;
  const g = Number.parseInt(clean.slice(3, 5), 16) / 255;
  const b = Number.parseInt(clean.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return {
    h: Math.round(h),
    s: max === 0 ? 0 : d / max,
    v: max,
  };
}

/**
 * @primitive ColorPicker
 * @invariants
 * - Renders a `12px` (`rounded-control`) trigger button with live color swatch + mono hex value,
 *   opening a full 2D Saturation/Value drag pad + Hue spectrum slider + synced Hex `<Input />`
 *   inside `<GlassPopover />` (automatic WebView2 `SetWindowRgn` cutout coordination).
 * - Uses `cn()` from `packages/ui/src/lib/cn.ts` exclusively (zero `classList`, zero feature imports).
 * @consumers `GenUiForm`, Theme Studio, Accent & Custom Appearance settings
 */
export function ColorPicker(props: ColorPickerProps): JSX.Element {
  let triggerRef: HTMLButtonElement | undefined;
  let padRef: HTMLDivElement | undefined;
  const [open, setOpen] = createSignal(false);
  const initialValue = untrack(() => props.value);
  const [hsv, setHsv] = createSignal<HsvColor>(hexToHsv(initialValue));
  const [hexDraft, setHexDraft] = createSignal(
    isValidHexColor(initialValue) ? initialValue.trim().toLowerCase() : '#f5c451',
  );
  let dragging = false;

  createEffect(
    () => props.value,
    (value) => {
      if (isValidHexColor(value)) {
        const normalized = value.trim().toLowerCase();
        setHexDraft(normalized);
        setHsv(hexToHsv(normalized));
      }
    },
  );

  const currentHex = (): string => hsvToHex(hsv().h, hsv().s, hsv().v);

  const commitHsv = (next: HsvColor): void => {
    setHsv(next);
    const hex = hsvToHex(next.h, next.s, next.v);
    setHexDraft(hex);
    props.onChange(hex);
  };

  const updateSvFromPointer = (clientX: number, clientY: number): void => {
    if (!padRef) return;
    const rect = padRef.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const s = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
    commitHsv({ h: hsv().h, s, v });
  };

  return (
    <>
      <button
        ref={(el) => {
          triggerRef = el;
        }}
        type="button"
        disabled={props.disabled}
        aria-label={props.ariaLabel ?? 'Choose color'}
        aria-expanded={open() ? 'true' : 'false'}
        aria-haspopup="dialog"
        data-color-picker="true"
        class={cn('ura-picker-trigger', props.class)}
        onClick={() => {
          if (!props.disabled) setOpen((prev) => !prev);
        }}
      >
        <span class="ura-picker-trigger-left">
          <span
            class="ura-color-swatch"
            style={{ '--ura-picker-color': currentHex() }}
            aria-hidden="true"
          />
          <span class="font-code text-caption">{currentHex()}</span>
        </span>
        <ChevronDown
          class="w-3.5 h-3.5 stroke-icon text-fg-muted shrink-0 ura-chevron"
          data-open={open() ? 'true' : 'false'}
          aria-hidden="true"
        />
      </button>

      <GlassPopover
        open={open()}
        onClose={() => setOpen(false)}
        role="dialog"
        ariaLabel={props.ariaLabel ?? 'Color picker'}
        placement="down"
        align="start"
        anchorEl={() => triggerRef}
        class="ura-color-popover"
      >
        <div
          ref={(el) => {
            padRef = el;
          }}
          class="ura-sv-pad"
          style={{ '--ura-picker-hue': `${hsv().h}` }}
          onPointerDown={(e) => {
            dragging = true;
            e.currentTarget.setPointerCapture?.(e.pointerId);
            updateSvFromPointer(e.clientX, e.clientY);
          }}
          onPointerMove={(e) => {
            if (dragging) updateSvFromPointer(e.clientX, e.clientY);
          }}
          onPointerUp={() => {
            dragging = false;
          }}
          onPointerCancel={() => {
            dragging = false;
          }}
        >
          <div
            class="ura-sv-cursor"
            style={{
              '--ura-sv-x': `${(hsv().s * 100).toFixed(1)}%`,
              '--ura-sv-y': `${((1 - hsv().v) * 100).toFixed(1)}%`,
            }}
          />
        </div>

        <input
          type="range"
          min={0}
          max={360}
          step={1}
          value={hsv().h}
          aria-label="Hue"
          class="ura-hue-slider"
          onInput={(e) => {
            const nextH = Number(e.currentTarget.value);
            commitHsv({ h: nextH, s: hsv().s, v: hsv().v });
          }}
        />

        <div class="ura-color-readout-row">
          <span
            class="ura-color-preview-dot"
            style={{ '--ura-picker-color': currentHex() }}
            aria-hidden="true"
          />
          <div class="flex-1 min-w-0">
            <Input
              label="Hex color value"
              hideLabel
              value={hexDraft()}
              onInput={(val) => {
                setHexDraft(val);
                if (isValidHexColor(val)) {
                  const normalized = val.trim().toLowerCase();
                  setHsv(hexToHsv(normalized));
                  props.onChange(normalized);
                }
              }}
            />
          </div>
          <Button size="sm" variant="primary" onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      </GlassPopover>
    </>
  );
}
