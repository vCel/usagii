import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';

/** Semantic fill tone for {@link ProgressBar}. */
export type ProgressBarTone = 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'error';

/** Props for {@link ProgressBar}. */
export interface ProgressBarProps {
  /** Progress value on a 0–100 scale (clamped automatically). */
  readonly value: number;
  /** Semantic fill tone (defaults to `'info'`). */
  readonly tone?: ProgressBarTone;
  /** Optional accessible label for the progressbar role. */
  readonly ariaLabel?: string;
  /** Optional layout classes merged onto the outer track via `cn()`. */
  readonly class?: string;
}

/**
 * @primitive ProgressBar
 * @invariants
 * - Renders a slim `6px` pill progress track (`9999px` radius) with a clamped `0–100%` fill bar.
 * - Owns the dynamic percentage width CSS custom property (`--ura-progress-pct`) inside the
 *   primitive layer so feature consumers (`GenUiMetricBars`, `PagedPrompt`, etc.) stay free of
 *   inline `style={{ ... }}` under `@shadcn/lint`'s `no-inline-styles`.
 * - Uses `cn()` from `packages/ui/src/lib/cn.ts` exclusively (zero `classList`, zero feature imports).
 * @consumers `GenUiMetricBars`, `GenUiPagedPrompt`, `UsageMeter`, `OpenUiCardComponent`
 */
export function ProgressBar(props: ProgressBarProps): JSX.Element {
  const clamped = (): number => {
    if (!Number.isFinite(props.value)) return 0;
    return Math.max(0, Math.min(100, props.value));
  };

  return (
    <div
      role="progressbar"
      aria-label={props.ariaLabel}
      aria-valuenow={Math.round(clamped())}
      aria-valuemin={0}
      aria-valuemax={100}
      data-progress-bar="true"
      class={cn('ura-progress-track', props.class)}
    >
      <div
        class="ura-progress-fill"
        data-tone={props.tone ?? 'info'}
        style={{ '--ura-progress-pct': `${clamped()}%` }}
      />
    </div>
  );
}
