import type { JSX } from '@solidjs/web';
import type { AutoVerifyStatus } from '@usagii/shared';
import { Match, Show, Switch } from 'solid-js';
import { usePrimitiveTranslate } from '../../../components/primitives/shared';
import { Check, ShieldAlert, ShieldCheck, X } from '../../../primitives/icon';
import { OrbitalIconSpinner } from '../../../primitives/motion/OrbitalIconSpinner';
import type {
  InlineBlockComponentProps,
  InlineBlockRegistry,
} from '../../../registries/inlineBlockRegistry';

/** Payload of one `auto_verify.result` receipt as rendered in the timeline. */
export interface AutoVerifyReceiptPayload {
  readonly status: AutoVerifyStatus;
  readonly attempt: number;
  readonly maxRetries: number;
  readonly command: string;
  readonly summary: string;
  readonly willRetry?: boolean;
}

/**
 * @primitive AutoVerifyReceiptBlock (`'auto-verify-receipt'` inline block)
 * @invariants
 * - Compact `9999px` status pill (`.ura-auto-verify-pill`) mounted only through `<InlineBlockHost />`.
 * - Vector status glyphs only: `<OrbitalIconSpinner />` around `ShieldCheck` while running, `Check` when
 *   passed, `ShieldAlert` when failed, `X` when cancelled — never a generic status dot.
 * - One line: status label + monospace receipt/summary faded at the right edge; the attempt counter
 *   appears only when self-heal retries are configured. `role="status"` announces changes politely.
 * - Zero raw colors, pixel literals, or layout chrome (tokens live in `.ura-auto-verify-*`).
 * @consumers `<Timeline />`, `InlineBlockRegistry`, `registerDefaultChatInlineBlocks`
 */
export function AutoVerifyReceiptBlock(
  props: InlineBlockComponentProps<AutoVerifyReceiptPayload>,
): JSX.Element {
  const t = usePrimitiveTranslate();
  const label = (): string => {
    switch (props.payload.status) {
      case 'running':
        return t('chat.autoVerify.running');
      case 'passed':
        return t('chat.autoVerify.passed');
      case 'failed':
        return t('chat.autoVerify.failed');
      default:
        return t('chat.autoVerify.skipped');
    }
  };
  const detail = (): string =>
    props.payload.status === 'running' ? props.payload.command : props.payload.summary;
  return (
    <div
      class="ura-auto-verify-pill"
      data-auto-verify={props.id}
      data-status={props.payload.status}
      role="status"
      aria-live="polite"
      title={props.payload.summary}
    >
      <span class="ura-auto-verify-icon" aria-hidden="true">
        <Switch>
          <Match when={props.payload.status === 'running'}>
            <OrbitalIconSpinner active>
              <ShieldCheck class="stroke-icon w-3 h-3" aria-hidden="true" />
            </OrbitalIconSpinner>
          </Match>
          <Match when={props.payload.status === 'passed'}>
            <Check class="stroke-icon w-3 h-3" aria-hidden="true" />
          </Match>
          <Match when={props.payload.status === 'failed'}>
            <ShieldAlert class="stroke-icon w-3 h-3" aria-hidden="true" />
          </Match>
          <Match when={props.payload.status === 'skipped'}>
            <X class="stroke-icon w-3 h-3" aria-hidden="true" />
          </Match>
        </Switch>
      </span>
      <span class="ura-auto-verify-label">{label()}</span>
      <span class="ura-auto-verify-detail font-code">{detail()}</span>
      <Show when={props.payload.maxRetries > 0 && props.payload.attempt > 1}>
        <span class="ura-auto-verify-attempt font-code">
          {t('chat.autoVerify.attempt', { attempt: props.payload.attempt })}
        </span>
      </Show>
    </div>
  );
}

/** Registers the receipt block unless a custom/plugin override already owns the kind. */
export function ensureAutoVerifyInlineBlock(registry: InlineBlockRegistry): void {
  if (registry.has('auto-verify-receipt')) return;
  registry.register<AutoVerifyReceiptPayload>({
    kind: 'auto-verify-receipt',
    label: 'Auto-Verify receipt',
    component: AutoVerifyReceiptBlock,
  });
}
