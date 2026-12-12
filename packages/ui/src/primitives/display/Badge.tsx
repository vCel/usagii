import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import {
  ElevatedIcon,
  ErrorIcon,
  InfoIcon,
  NeutralIcon,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
  SuccessIcon,
  usePrimitiveTranslate,
  WarningIcon,
} from '../../components/primitives/shared';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';

/** Semantic tone variants supported by {@link Badge}. */
export type BadgeTone =
  | 'neutral'
  | 'accent'
  | 'info'
  | 'success'
  | 'warning'
  | 'error'
  | 'elevated';

/** Density tiers for {@link Badge}. */
export type BadgeSize = 'xs' | 'sm';

/** Visual fill variants for {@link Badge} (always borderless). */
export type BadgeVariant = 'subtle' | 'solid';

/** Corner geometry for {@link Badge}. */
export type BadgeShape = 'pill' | 'square';

/**
 * Props for {@link Badge}.
 */
export interface BadgeProps {
  readonly tone?: BadgeTone;
  /** Compact `xs` (18px) vs default `sm` (20px). */
  readonly size?: BadgeSize;
  /** Borderless `subtle` tonal tint (default) or high-contrast `solid` fill. */
  readonly variant?: BadgeVariant;
  /** `pill` (`9999px`, default) or `square` (`8px` row radius). */
  readonly shape?: BadgeShape;
  /** Show the leading semantic glyph (defaults to `true`; always shown on `warning` per R6). */
  readonly showIcon?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly interactive?: boolean;
  readonly locale?: SupportedLocale;
  readonly class?: string;
  readonly children?: JSX.Element;
}

function renderToneIcon(tone: BadgeTone): JSX.Element {
  switch (tone) {
    case 'neutral':
    case 'accent':
      return <NeutralIcon />;
    case 'info':
      return <InfoIcon />;
    case 'success':
      return <SuccessIcon />;
    case 'warning':
      return <WarningIcon />;
    case 'error':
      return <ErrorIcon />;
    case 'elevated':
      return <ElevatedIcon />;
  }
}

const SUBTLE_TONE_CLASSES: Readonly<Record<BadgeTone, string>> = {
  neutral: 'bg-element-fill-rest text-fg-primary',
  accent: 'bg-accent-subtle text-accent-fg',
  info: 'bg-status-info-bg text-status-info-fg',
  success: 'bg-status-success-bg text-status-success-fg',
  warning: 'bg-safety-warning-bg text-safety-warning-fg backdrop-blur-safety',
  error: 'bg-safety-error-bg text-safety-error-fg backdrop-blur-safety',
  elevated: 'bg-safety-elevated-bg text-safety-elevated-fg backdrop-blur-safety',
};

const SOLID_TONE_CLASSES: Readonly<Record<BadgeTone, string>> = {
  neutral: 'bg-fg-primary text-bg-canvas',
  accent: 'bg-accent-solid text-accent-on-solid',
  info: 'bg-status-info-fg text-bg-canvas',
  success: 'bg-status-success-fg text-bg-canvas',
  warning: 'bg-safety-warning-fg text-bg-canvas',
  error: 'bg-safety-error-solid text-safety-error-on-solid',
  elevated: 'bg-safety-elevated-fg text-bg-canvas',
};

/**
 * @primitive Badge
 * @invariants
 * - Borderless tonal (`subtle`, default) or high-contrast (`solid`) status badge across 7 semantic
 *   tones (`neutral`, `accent`, `info`, `success`, `warning`, `error`, `elevated`), two densities
 *   (`xs` 18px, `sm` 20px), and two shapes (`pill` `9999px`, `square` `8px` row radius).
 * - Enforces R6 accessibility on `warning`: always renders the warning icon and prefixes the
 *   localized `"Warning:"` label regardless of `showIcon`.
 * - Interactive badges keep a persistent `translate3d(0, 0, 0)` compositor layer (`will-change: transform`)
 *   and rebound on `--ura-spring-snappy` (disabled under reduced motion).
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `ComposerDraftParts`, `SubagentCard`, `GenUiStatusCards`, `GenUiTable`, `GenUiSteps`, `GenUiSecretInput`, `ComponentKitShowcase`, `ComponentDocPage`, `packages/ui/src/dev/kit/docs/display.tsx`
 */
export function Badge(props: BadgeProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const tone = (): BadgeTone => props.tone ?? 'neutral';
  const size = (): BadgeSize => props.size ?? 'sm';
  const variant = (): BadgeVariant => props.variant ?? 'subtle';
  const shape = (): BadgeShape => props.shape ?? 'pill';
  const iconVisible = (): boolean => tone() === 'warning' || props.showIcon !== false;

  // R6: warning badges must always expose a visible localized warning label alongside icon and colour.
  const warningLabelPrefix = (): string | undefined => {
    const warningWord = t('badge.warningLabel');
    const content = props.children;
    if (typeof content === 'string') {
      const trimmed = content.trim();
      if (trimmed.length === 0) {
        return warningWord;
      }
      if (trimmed.toLowerCase().startsWith(warningWord.toLowerCase())) {
        return undefined;
      }
      return `${warningWord}: `;
    }
    return content === undefined || content === null || content === false
      ? warningWord
      : `${warningWord}: `;
  };

  const toneSurfaceClass = (): string =>
    variant() === 'solid' ? SOLID_TONE_CLASSES[tone()] : SUBTLE_TONE_CLASSES[tone()];

  return (
    <div class="inline-flex flex-col items-start gap-2 font-ui">
      <span
        data-tone={tone()}
        data-size={size()}
        data-variant={variant()}
        data-shape={shape()}
        tabindex={props.interactive && !props.disabled ? 0 : undefined}
        aria-disabled={props.disabled ? 'true' : undefined}
        aria-busy={props.loading ? 'true' : undefined}
        class={cn(
          'inline-flex items-center gap-1 leading-none font-label whitespace-nowrap select-none transition-colors duration-fast ease-motion',
          size() === 'xs' ? 'ura-badge-xs px-1.5 text-caption' : 'ura-badge-slim px-2 text-caption',
          shape() === 'square' ? 'rounded-row' : 'rounded-pill',
          toneSurfaceClass(),
          Boolean(props.disabled) && 'opacity-60 text-fg-disabled cursor-not-allowed',
          Boolean(props.interactive && !props.disabled) &&
            'ura-badge-interactive cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring',
          props.class,
        )}
      >
        <Show when={iconVisible()}>{renderToneIcon(tone())}</Show>
        <Show when={tone() === 'warning'} fallback={<span>{props.children}</span>}>
          <span>
            {warningLabelPrefix() ?? ''}
            {props.children}
          </span>
        </Show>
      </span>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error}>{(message) => <PrimitiveErrorNote message={message()} />}</Show>
    </div>
  );
}
