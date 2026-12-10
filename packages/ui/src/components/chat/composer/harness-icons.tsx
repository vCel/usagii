import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { getHarnessIconSpec, harnessIconTint } from '../../../lib/harness-icon-catalog';
import { resolveIconAssetUrl } from '../../../lib/provider-icon-catalog';
import { Bot, FlaskConical } from '../../../primitives/icon';

export interface HarnessIconProps {
  id: string;
}

/** Compact harness/route mark shown in Composer tabs, ModelEffortCapsule, and Timeline footers. */
export function HarnessIcon(props: HarnessIconProps): JSX.Element {
  const key = () => props.id.toLowerCase();
  const spec = () => getHarnessIconSpec(props.id);

  return (
    <Show
      when={spec().assetPath}
      fallback={
        <Show
          when={key() === 'fake'}
          fallback={<Bot aria-hidden="true" class="ura-cmp-trigger-icon ura-cmp-tone-muted" />}
        >
          <FlaskConical aria-hidden="true" class="ura-cmp-trigger-icon ura-cmp-tone-muted" />
        </Show>
      }
    >
      {(assetPath) => (
        <span
          aria-hidden="true"
          data-harness-icon={key()}
          class="ura-cmp-trigger-icon ura-cmp-logo-mask"
          style={{
            '--ura-provider-logo-src': `url("${resolveIconAssetUrl(assetPath())}")`,
            '--ura-provider-logo-tint': harnessIconTint(spec()),
          }}
        />
      )}
    </Show>
  );
}
