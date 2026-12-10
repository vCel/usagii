import type { JSX } from '@solidjs/web';
import { For, Match, Show, Switch } from 'solid-js';
import { Button } from '../../components/primitives/Button';
import { cn } from '../../lib/cn';
import { ArrowRight } from '../icon';

/** Layout variant for {@link MediaCard}. */
export type MediaCardVariant = 'overlay' | 'split' | 'compact';

/** Props for {@link MediaCard}. */
export interface MediaCardProps {
  /** Layout presentation: `'overlay'` (full-bleed + frosted caption), `'split'` (side-by-side), or `'compact'` (thumbnail row). */
  readonly variant?: MediaCardVariant;
  /** Image source URL (validated by {@link sanitizeMediaSrc}; blocked external beacons fall back cleanly). */
  readonly src?: string;
  /** Accessible alternative text for the image. */
  readonly alt?: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly badge?: string;
  readonly chips?: readonly string[];
  readonly href?: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  /** Optional layout classes merged onto the outer card via `cn()`. */
  readonly class?: string;
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[a-zA-Z0-9+/=]+$/;

/**
 * Validates media image sources to preserve Usagii's zero-beacon Tauri CSP:
 * allows local/relative paths, `asset:` / `tauri:` / `blob:` URLs, and safe raster `data:image/*`
 * URIs; rejects `javascript:`, SVG data URIs, and unallowlisted remote origins.
 */
export function sanitizeMediaSrc(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\t\r\n]/.test(trimmed)) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) {
    return trimmed;
  }
  if (
    trimmed.startsWith('asset://') ||
    trimmed.startsWith('https://asset.localhost/') ||
    trimmed.startsWith('http://asset.localhost/') ||
    trimmed.startsWith('blob:')
  ) {
    return trimmed;
  }
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) return trimmed;
  return null;
}

function sanitizeSafeLink(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  return null;
}

/**
 * @primitive MediaCard
 * @invariants
 * - Content-agnostic visual card primitive supporting `'overlay'`, `'split'`, and `'compact'`
 *   layouts composable inside `Stack`, `Grid`, or horizontal strips.
 * - Enforces {@link sanitizeMediaSrc} so untrusted remote tracking pixels and `javascript:` /
 *   inline SVG data URIs are never loaded; falls back to a calm tokenized placeholder surface.
 * - Omits interactive arrow/action buttons when neither `href` nor `onAction` is supplied.
 * - Uses `cn()` from `packages/ui/src/lib/cn.ts` exclusively (zero `classList`, zero feature imports).
 * @consumers `GenUiMediaCard`, workspace screenshot previews, visual comparison carousels
 */
export function MediaCard(props: MediaCardProps): JSX.Element {
  const variant = (): MediaCardVariant => props.variant ?? 'split';
  const safeSrc = (): string | null => sanitizeMediaSrc(props.src);
  const safeHref = (): string | null => sanitizeSafeLink(props.href);

  const renderMedia = (): JSX.Element => (
    <Show when={safeSrc()} fallback={<div class="ura-media-placeholder" aria-hidden="true" />}>
      {(src) => <img class="ura-media-img" src={src()} alt={props.alt ?? props.title} />}
    </Show>
  );

  return (
    <Switch>
      <Match when={variant() === 'overlay'}>
        <article
          data-media-card="true"
          data-variant="overlay"
          class={cn('ura-media-card-overlay', props.class)}
        >
          {renderMedia()}
          <div class="ura-media-overlay-top">
            <Show when={props.badge} fallback={<span />}>
              {(badge) => <span class="ura-media-pill">{badge()}</span>}
            </Show>
            <Show when={props.onAction}>
              {(onAction) => (
                <button
                  type="button"
                  class="ura-media-arrow-btn"
                  aria-label={props.actionLabel ?? props.title}
                  onClick={() => onAction()()}
                >
                  <ArrowRight class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />
                </button>
              )}
            </Show>
            <Show when={!props.onAction && safeHref()}>
              {(href) => (
                <a
                  class="ura-media-arrow-btn"
                  href={href()}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={props.actionLabel ?? props.title}
                >
                  <ArrowRight class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />
                </a>
              )}
            </Show>
          </div>
          <div class="ura-media-overlay-caption">
            <span class="ura-media-title">{props.title}</span>
            <Show when={props.subtitle}>
              {(sub) => <span class="ura-media-subtitle">{sub()}</span>}
            </Show>
          </div>
        </article>
      </Match>

      <Match when={variant() === 'compact'}>
        <article
          data-media-card="true"
          data-variant="compact"
          class={cn('ura-media-card-compact', props.class)}
        >
          <div class="ura-media-compact-thumb">{renderMedia()}</div>
          <div class="ura-media-split-copy">
            <div class="ura-media-split-head">
              <span class="ura-media-title">{props.title}</span>
              <Show when={props.badge}>
                {(badge) => <span class="ura-info-chip">{badge()}</span>}
              </Show>
            </div>
            <Show when={props.subtitle}>
              {(sub) => <p class="ura-media-subtitle m-0">{sub()}</p>}
            </Show>
          </div>
        </article>
      </Match>

      <Match when={true}>
        <article
          data-media-card="true"
          data-variant="split"
          class={cn('ura-media-card-split', props.class)}
        >
          <div class="ura-media-split-art">{renderMedia()}</div>
          <div class="ura-media-split-body">
            <div class="ura-media-split-copy">
              <div class="ura-media-split-head">
                <span class="ura-media-title">{props.title}</span>
                <Show when={props.badge}>
                  {(badge) => <span class="ura-info-chip">{badge()}</span>}
                </Show>
              </div>
              <Show when={props.subtitle}>
                {(sub) => <p class="ura-media-subtitle m-0">{sub()}</p>}
              </Show>
            </div>

            <Show when={(props.chips && props.chips.length > 0) || props.onAction}>
              <div class="ura-media-split-foot">
                <Show when={props.chips && props.chips.length > 0}>
                  <div class="ura-chip-strip">
                    <For each={props.chips}>
                      {(chip) => <span class="ura-info-chip">{chip}</span>}
                    </For>
                  </div>
                </Show>
                <Show when={props.onAction}>
                  {(onAction) => (
                    <Button size="xs" variant="primary" onClick={() => onAction()()}>
                      {props.actionLabel ?? 'Inspect'}
                    </Button>
                  )}
                </Show>
              </div>
            </Show>
          </div>
        </article>
      </Match>
    </Switch>
  );
}
