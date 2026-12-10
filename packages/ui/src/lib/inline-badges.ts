/**
 * @primitive Inline badge syntax parser (`:badge[Label]{tone style}`).
 * @invariants
 * - Pure TypeScript tokenizer with zero DOM, zero HTML-injection vectors, and zero `features/*` imports.
 * - Parses `:badge[Label]`, `:badge[Label]{tone}`, and `:badge[Label]{tone variant shape}` using strict
 *   allowlists for `tone` (`neutral | success | warning | error | info | accent`), `variant`
 *   (`soft | outline | solid`), and `shape` (`rounded | square`). Unknown modifiers are ignored safely.
 * - `stripInlineBadgeMarkup` returns plain human-readable text for sorting, copy-to-clipboard, and accessibility.
 * @consumers `packages/ui/src/lib/markdown.ts`, `packages/ui/src/primitives/display/DataTable.tsx`,
 * `packages/ui/src/features/genui/GenUiKeyValueCard.tsx`
 */

export type InlineBadgeTone = 'neutral' | 'success' | 'warning' | 'error' | 'info' | 'accent';
export type InlineBadgeVariant = 'soft' | 'outline' | 'solid';
export type InlineBadgeShape = 'rounded' | 'square';

export interface InlineBadgeSpec {
  readonly label: string;
  readonly tone: InlineBadgeTone;
  readonly variant: InlineBadgeVariant;
  readonly shape: InlineBadgeShape;
}

export type InlineBadgeSegment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'badge'; readonly badge: InlineBadgeSpec };

const BADGE_TONES = new Set<InlineBadgeTone>([
  'neutral',
  'success',
  'warning',
  'error',
  'info',
  'accent',
]);
const BADGE_VARIANTS = new Set<InlineBadgeVariant>(['soft', 'outline', 'solid']);
const BADGE_SHAPES = new Set<InlineBadgeShape>(['rounded', 'square']);

/** Matches a single `:badge[Label]` or `:badge[Label]{modifiers}` directive at the start of a string. */
export const INLINE_BADGE_HEAD_RE = /^:badge\[([^\]\r\n]{1,64})\](?:\{([a-zA-Z0-9\s_-]{1,48})\})?/;

/** Global matcher for scanning plain strings (table cells, key-value rows) for inline badge directives. */
const INLINE_BADGE_GLOBAL_RE = /:badge\[([^\]\r\n]{1,64})\](?:\{([a-zA-Z0-9\s_-]{1,48})\})?/g;

export function parseInlineBadgeModifiers(rawModifiers: string | undefined): {
  readonly tone: InlineBadgeTone;
  readonly variant: InlineBadgeVariant;
  readonly shape: InlineBadgeShape;
} {
  let tone: InlineBadgeTone = 'neutral';
  let variant: InlineBadgeVariant = 'soft';
  let shape: InlineBadgeShape = 'rounded';

  if (!rawModifiers) {
    return { tone, variant, shape };
  }

  for (const part of rawModifiers.trim().toLowerCase().split(/\s+/)) {
    if (!part) continue;
    if (BADGE_TONES.has(part as InlineBadgeTone)) {
      tone = part as InlineBadgeTone;
    } else if (BADGE_VARIANTS.has(part as InlineBadgeVariant)) {
      variant = part as InlineBadgeVariant;
    } else if (BADGE_SHAPES.has(part as InlineBadgeShape)) {
      shape = part as InlineBadgeShape;
    }
  }

  return { tone, variant, shape };
}

export function matchInlineBadgeAtStart(
  src: string,
): { readonly raw: string; readonly badge: InlineBadgeSpec } | null {
  const match = INLINE_BADGE_HEAD_RE.exec(src);
  if (!match) return null;
  const label = (match[1] ?? '').trim();
  if (!label) return null;
  const { tone, variant, shape } = parseInlineBadgeModifiers(match[2]);
  return {
    raw: match[0],
    badge: { label, tone, variant, shape },
  };
}

export function parseInlineBadgeSegments(input: string): readonly InlineBadgeSegment[] {
  if (!input.includes(':badge[')) {
    return input ? [{ kind: 'text', text: input }] : [];
  }

  const segments: InlineBadgeSegment[] = [];
  INLINE_BADGE_GLOBAL_RE.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null = INLINE_BADGE_GLOBAL_RE.exec(input);

  while (match !== null) {
    const label = (match[1] ?? '').trim();
    if (label.length > 0) {
      if (match.index > lastIndex) {
        segments.push({ kind: 'text', text: input.slice(lastIndex, match.index) });
      }
      const { tone, variant, shape } = parseInlineBadgeModifiers(match[2]);
      segments.push({
        kind: 'badge',
        badge: { label, tone, variant, shape },
      });
      lastIndex = match.index + match[0].length;
    }
    match = INLINE_BADGE_GLOBAL_RE.exec(input);
  }

  if (lastIndex < input.length) {
    segments.push({ kind: 'text', text: input.slice(lastIndex) });
  }

  return segments;
}

export function stripInlineBadgeMarkup(input: string): string {
  if (!input.includes(':badge[')) return input;
  return parseInlineBadgeSegments(input)
    .map((seg) => (seg.kind === 'badge' ? seg.badge.label : seg.text))
    .join('');
}
