import type { JSX } from '@solidjs/web';
import { createMemo, Show } from 'solid-js';
import type { InlineBlockKind, InlineBlockRegistry } from '../../registries/inlineBlockRegistry';
import { ErrorBoundaryCard } from '../controls/ErrorBoundaryCard';

/** Props for {@link InlineBlockHost}. */
export interface InlineBlockHostProps<TPayload = unknown> {
  readonly id: string;
  readonly kind: InlineBlockKind;
  readonly resourceUri?: string;
  readonly payload: TPayload;
  readonly registry: InlineBlockRegistry;
}

/**
 * @primitive InlineBlockHost
 * @invariants
 * - Resolves stream-embedded cards and `SEP-1865` `ui://` MCP App resources via `InlineBlockRegistry`.
 * - Wraps every mounted block in `<ErrorBoundaryCard />` so faulty plugin or stream renderers degrade safely.
 * @consumers Chat timeline, `InlineBlockRegistry` (`Reasoning Pill`, `Subagent Card`, `Inline Diff Card`, `Approval Gate`, `Ephemeral Secret`, `JIT Tool Install`, `MCP Apps ui:// iframe`)
 */
export function InlineBlockHost<TPayload = unknown>(
  props: InlineBlockHostProps<TPayload>,
): JSX.Element {
  const registration = createMemo(() => props.registry.resolve(props.kind, props.resourceUri));

  return (
    <div data-inline-block-host={props.id} data-inline-block-kind={props.kind}>
      <Show
        when={registration()}
        keyed
        fallback={
          <div
            data-unknown-inline-block={props.kind}
            class="rounded-control border border-solid border-border-subtle bg-bg-subtle px-3 py-2 text-caption font-code text-fg-muted"
          >
            Unsupported inline block: {props.kind}
          </div>
        }
      >
        {(reg) => {
          const BlockComponent = reg.component;
          return (
            <ErrorBoundaryCard title={`${reg.label} crashed`}>
              <BlockComponent
                id={props.id}
                kind={props.kind}
                resourceUri={props.resourceUri}
                payload={props.payload}
              />
            </ErrorBoundaryCard>
          );
        }}
      </Show>
    </div>
  );
}
