import type { JSX } from '@solidjs/web';
import type { JitInstallBlockPayload } from '@usagii/shared';
import { createSignal, Show } from 'solid-js';
import { Button } from '../../components/primitives/Button';
import { cn } from '../../lib/cn';
import { Download, Package } from '../../primitives/icon';
import { CollapsibleCard } from '../../primitives/inline-block/CollapsibleCard';
import type {
  InlineBlockComponentProps,
  InlineBlockRegistry,
} from '../../registries/inlineBlockRegistry';

export interface JitInstallCardHandlers {
  readonly onInstallAndContinue: (toolId: string, blockId: string) => Promise<void> | void;
  readonly onCancel?: (toolId: string, blockId: string) => Promise<void> | void;
}

export interface JitInstallCardProps extends InlineBlockComponentProps<JitInstallBlockPayload> {
  readonly handlers?: JitInstallCardHandlers;
}

/**
 * @primitive JitInstallCard
 * @invariants
 * - Feature consumer mounted via `InlineBlockRegistry` (`'jit-tool-install'`) inside `<InlineBlockHost />`.
 * - Uses `<CollapsibleCard />` (`rounded-field`) and `9999px` pill `<Button />` controls on Warm Usagi semantic tokens; never renders raw fixed overlays or custom backdrops.
 * - Pauses a workflow turn on `'not_installed'`, locks into local `'ready'` on completion to prevent double-installs even before parent props refresh, and resumes execution seamlessly.
 * @consumers `<InlineBlockHost />`, `InlineBlockRegistry`, `runWithJitInstallGate`
 */
export function JitInstallCard(props: JitInstallCardProps): JSX.Element {
  const [installingLocal, setInstallingLocal] = createSignal(false);
  const [completedLocal, setCompletedLocal] = createSignal(false);
  const [localError, setLocalError] = createSignal<string | undefined>(undefined);

  const effectiveStatus = () => {
    if (completedLocal()) return 'ready';
    if (installingLocal()) return 'installing';
    return props.payload.status;
  };

  const statusLabel = (): string => {
    switch (effectiveStatus()) {
      case 'ready':
        return 'Ready';
      case 'installing':
        return 'Installing...';
      case 'error':
        return 'Failed';
      default:
        return `Optional ~${Math.round(props.payload.sizeEstimateMb)} MB`;
    }
  };

  const handleInstall = async (): Promise<void> => {
    if (!props.handlers || installingLocal() || effectiveStatus() === 'installing') return;
    setLocalError(undefined);
    setInstallingLocal(true);
    try {
      await props.handlers.onInstallAndContinue(props.payload.toolId, props.id);
      setCompletedLocal(true);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingLocal(false);
    }
  };

  const handleCancel = (): void => {
    if (!props.handlers?.onCancel || effectiveStatus() === 'installing') return;
    void Promise.resolve(props.handlers.onCancel(props.payload.toolId, props.id)).catch(
      () => undefined,
    );
  };

  const displayedError = () => localError() ?? props.payload.errorMessage;

  return (
    <CollapsibleCard
      id={`jit-install-${props.id}`}
      title={props.payload.displayName}
      subtitle={props.payload.requestedCapability}
      icon={<Package class="w-4 h-4 stroke-icon text-fg-secondary" aria-hidden="true" />}
      statusBadge={
        <span
          role="status"
          aria-live="polite"
          data-jit-status={effectiveStatus()}
          class={cn(
            'inline-flex items-center rounded-pill border border-solid px-2 py-1 text-caption font-label',
            {
              'border-status-success-border bg-status-success-bg text-status-success-fg':
                effectiveStatus() === 'ready',
              'border-status-info-border bg-status-info-bg text-status-info-fg':
                effectiveStatus() === 'installing',
              'border-safety-error-border bg-safety-error-bg text-safety-error-fg':
                effectiveStatus() === 'error',
              'border-border-subtle bg-bg-subtle text-fg-secondary':
                effectiveStatus() === 'not_installed',
            },
          )}
        >
          {statusLabel()}
        </span>
      }
      defaultOpen
    >
      <div class="flex flex-col gap-3 pt-1 font-ui">
        <p class="m-0 text-body text-fg-secondary">{props.payload.description}</p>

        <div class="flex flex-wrap items-center gap-2 rounded-field border border-solid border-border-subtle bg-bg-subtle px-3 py-2 text-caption text-fg-muted">
          <span class="font-code text-fg-primary">{props.payload.toolId}</span>
          <span>•</span>
          <span>0 MB browser binaries (uses isolated preview CDP)</span>
          <Show when={props.payload.installPathHint}>
            {(hint) => (
              <span class="ml-auto font-code text-fg-muted truncate" title={hint()}>
                {hint()}
              </span>
            )}
          </Show>
        </div>

        <Show when={displayedError()}>
          {(err) => (
            <div
              role="alert"
              class="rounded-field border border-solid border-safety-error-border bg-safety-error-bg px-3 py-2 text-caption text-safety-error-fg"
            >
              {err()}
            </div>
          )}
        </Show>

        <Show when={effectiveStatus() !== 'ready'}>
          <div class="flex items-center justify-end gap-2">
            <Show when={props.handlers?.onCancel}>
              <Button
                variant="ghost"
                size="sm"
                disabled={effectiveStatus() === 'installing'}
                onClick={handleCancel}
              >
                Cancel
              </Button>
            </Show>
            <Button
              variant="primary"
              size="sm"
              loading={effectiveStatus() === 'installing'}
              disabled={effectiveStatus() === 'installing'}
              loadingLabel="Installing..."
              onClick={() => {
                void handleInstall();
              }}
            >
              <Download class="w-4 h-4 stroke-icon" aria-hidden="true" />
              <span>Install & Continue</span>
            </Button>
          </div>
        </Show>
      </div>
    </CollapsibleCard>
  );
}

/**
 * Registers both `'jit-tool-install'` (internal registry key) and `'jit_install'` (wire stream block alias)
 * on an `InlineBlockRegistry` so pause/install/resume cards mount uniformly in `<InlineBlockHost />`.
 */
export function registerJitInstallBlock(
  registry: InlineBlockRegistry,
  handlers: JitInstallCardHandlers,
): () => void {
  const disposeHyphen = registry.register<JitInstallBlockPayload>({
    kind: 'jit-tool-install',
    label: 'Optional Tool Install',
    component: (props) => <JitInstallCard {...props} handlers={handlers} />,
  });
  const disposeSnake = registry.register<JitInstallBlockPayload>({
    kind: 'jit_install',
    label: 'Optional Tool Install',
    component: (props) => <JitInstallCard {...props} handlers={handlers} />,
  });
  return () => {
    disposeHyphen();
    disposeSnake();
  };
}
