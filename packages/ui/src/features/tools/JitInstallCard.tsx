import type { JSX } from '@solidjs/web';
import type { JitInstallBlockPayload } from '@usagii/shared';
import { createSignal, Show } from 'solid-js';
import { Button } from '../../components/primitives/Button';
import { cn } from '../../lib/cn';
import { Check, Download, Package } from '../../primitives/icon';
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
 * - Renders a borderless tonal `rounded-panel` surface with a circular icon well, single-line metadata,
 *   and `9999px` pill `<Button />` controls on Warm Usagi semantic tokens; collapses to a single-line
 *   installed receipt once `'ready'`. Never renders raw fixed overlays or custom backdrops.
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
    <Show
      when={effectiveStatus() !== 'ready'}
      fallback={
        <div id={`jit-install-${props.id}`} class="ura-jit-receipt font-ui">
          <span class="ura-jit-receipt-icon" aria-hidden="true">
            <Check class="w-3.5 h-3.5 stroke-icon" />
          </span>
          <span class="ura-jit-receipt-title">{props.payload.displayName}</span>
          <span
            class="ura-jit-receipt-meta"
            role="status"
            aria-live="polite"
            data-jit-status="ready"
          >
            Ready
          </span>
        </div>
      }
    >
      <section
        id={`jit-install-${props.id}`}
        class="ura-jit-card font-ui"
        aria-label={props.payload.displayName}
      >
        <div class="ura-jit-header">
          <div class="ura-jit-title-group">
            <span class="ura-jit-icon-well" aria-hidden="true">
              <Package class="w-4 h-4 stroke-icon" />
            </span>
            <div class="ura-jit-heading">
              <span class="ura-jit-title">{props.payload.displayName}</span>
              <span class="ura-jit-subtitle">{props.payload.requestedCapability}</span>
            </div>
          </div>
          <span
            role="status"
            aria-live="polite"
            data-jit-status={effectiveStatus()}
            class={cn('ura-jit-status-pill text-caption font-label', {
              'is-installing': effectiveStatus() === 'installing',
              'is-error': effectiveStatus() === 'error',
            })}
          >
            {statusLabel()}
          </span>
        </div>

        <p class="m-0 text-body text-fg-secondary">{props.payload.description}</p>

        <div class="ura-jit-meta-line text-caption text-fg-muted">
          <span class="font-code text-fg-secondary">{props.payload.toolId}</span>
          <span>0 MB browser binaries (uses isolated preview CDP)</span>
          <Show when={props.payload.installPathHint}>
            {(hint) => (
              <span class="font-code text-fg-muted truncate" title={hint()}>
                {hint()}
              </span>
            )}
          </Show>
        </div>

        <Show when={displayedError()}>
          {(err) => (
            <div role="alert" class="ura-jit-error text-caption">
              {err()}
            </div>
          )}
        </Show>

        <div class="ura-jit-actions">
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
      </section>
    </Show>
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
