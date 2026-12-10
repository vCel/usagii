import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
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
} from './shared';

/**
 * Semantic tone variants supported by {@link Badge}.
 */
export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'error' | 'elevated';

/**
 * Props for {@link Badge}.
 */
export interface BadgeProps {
  readonly tone?: BadgeTone;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly interactive?: boolean;
  readonly locale?: SupportedLocale;
  readonly children?: JSX.Element;
}

function renderToneIcon(tone: BadgeTone): JSX.Element {
  switch (tone) {
    case 'neutral':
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

/**
 * Status and safety badge primitive; enforces R6 icon + visible localized label + colour on warning.
 */
export function Badge(props: BadgeProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const tone = (): BadgeTone => props.tone ?? 'neutral';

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

  return (
    <div class="inline-flex flex-col items-start gap-2 font-ui">
      <span
        data-tone={tone()}
        tabindex={props.interactive && !props.disabled ? 0 : undefined}
        aria-disabled={props.disabled ? 'true' : undefined}
        aria-busy={props.loading ? 'true' : undefined}
        class={cn(
          'ura-badge-slim inline-flex items-center gap-1 px-2 rounded-pill border-glass-hairline border-solid text-caption leading-none font-label transition-colors duration-fast ease-motion',
          tone() === 'neutral' && 'bg-element-fill-rest border-border-subtle',
          tone() === 'neutral' && !props.disabled && 'text-fg-primary',
          tone() === 'info' && 'bg-status-info-bg border-status-info-border',
          tone() === 'info' && !props.disabled && 'text-status-info-fg',
          tone() === 'success' && 'bg-status-success-bg border-status-success-border',
          tone() === 'success' && !props.disabled && 'text-status-success-fg',
          tone() === 'warning' &&
            'bg-safety-warning-bg border-safety-warning-border backdrop-blur-safety',
          tone() === 'warning' && !props.disabled && 'text-safety-warning-fg',
          tone() === 'error' &&
            'bg-safety-error-bg border-safety-error-border backdrop-blur-safety',
          tone() === 'error' && !props.disabled && 'text-safety-error-fg',
          tone() === 'elevated' &&
            'bg-safety-elevated-bg border-safety-elevated-border backdrop-blur-safety',
          tone() === 'elevated' && !props.disabled && 'text-safety-elevated-fg',
          Boolean(props.disabled) && 'text-fg-disabled border-dashed cursor-not-allowed',
          Boolean(props.interactive && !props.disabled) &&
            'cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring active:scale-press active:duration-press active:ease-press',
        )}
      >
        {renderToneIcon(tone())}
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
