import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { Code, Compass, Cpu, Layers, Sparkles, Terminal, Zap } from '../primitives/icon';
import { getHarnessIconSpec, type HarnessGlyphKind, harnessIconTint } from './harness-icon-catalog';
import { resolveIconAssetUrl } from './provider-icon-catalog';

function renderGlyph(kind: HarnessGlyphKind): JSX.Element {
  switch (kind) {
    case 'code':
      return <Code class="stroke-icon w-4 h-4" aria-hidden="true" />;
    case 'zap':
      return <Zap class="stroke-icon w-4 h-4" aria-hidden="true" />;
    case 'sparkles':
      return <Sparkles class="stroke-icon w-4 h-4" aria-hidden="true" />;
    case 'compass':
      return <Compass class="stroke-icon w-4 h-4" aria-hidden="true" />;
    case 'layers':
      return <Layers class="stroke-icon w-4 h-4" aria-hidden="true" />;
    case 'cpu':
      return <Cpu class="stroke-icon w-4 h-4" aria-hidden="true" />;
    default:
      return <Terminal class="stroke-icon w-4 h-4" aria-hidden="true" />;
  }
}

/**
 * Shared harness logo tile used by both the unified Harnesses page and the 3-column
 * Assigned Harnesses grid on Providers. Uses bundled vendor SVGs or Lucide glyphs in a
 * tinted rounded tile — never letter monograms.
 */
export function HarnessLogo(props: {
  readonly harnessId: string;
  readonly compact?: boolean;
}): JSX.Element {
  const spec = () => getHarnessIconSpec(props.harnessId);
  const logoClass = () =>
    props.compact ? 'ura-provider-logo ura-harness-logo-sm' : 'ura-provider-logo';
  const glyphClass = () =>
    props.compact ? 'ura-provider-plug ura-harness-logo-sm' : 'ura-provider-plug';

  return (
    <Show
      when={spec().assetPath}
      fallback={
        <span
          class={glyphClass()}
          aria-hidden="true"
          style={{ '--ura-provider-logo-tint': harnessIconTint(spec()) }}
        >
          {renderGlyph(spec().glyph ?? 'terminal')}
        </span>
      }
    >
      {(assetPath) => (
        <span
          class={logoClass()}
          aria-hidden="true"
          style={{
            '--ura-provider-logo-src': `url("${resolveIconAssetUrl(assetPath())}")`,
            '--ura-provider-logo-tint': harnessIconTint(spec()),
          }}
        />
      )}
    </Show>
  );
}
