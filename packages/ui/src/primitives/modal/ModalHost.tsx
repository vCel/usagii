import type { JSX } from '@solidjs/web';
import {
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  For,
  Show,
  untrack,
} from 'solid-js';
import type { ModalId, ModalRegistry } from '../../registries/modalRegistry';
import { ErrorBoundaryCard } from '../controls/ErrorBoundaryCard';
import type { BloomRect } from '../motion';
import { ModalShell } from './ModalShell';
import { isModalOverlayActive, subscribeModalOverlayActive } from './modal-overlay-bridge';

/** One active modal instance in the {@link ModalHost} stack. */
export interface ActiveModalEntry<TPayload = unknown> {
  readonly instanceId: string;
  readonly modalId: ModalId;
  readonly payload?: TPayload;
  /** Trigger the modal blooms out of. Prefer an Element: its rect is read when each bloom starts, so an exit aims where the trigger is now; a BloomRect is a fixed snapshot. */
  readonly origin?: Element | BloomRect;
}

/** Props for {@link ModalHost}. */
export interface ModalHostProps {
  readonly stack: readonly ActiveModalEntry[];
  readonly registry: ModalRegistry;
  readonly closeLabel?: string;
  readonly onClose: (instanceId: string) => void;
  readonly onModalOverlayActiveChange?: (active: boolean) => void;
}

/**
 * @primitive ModalHost
 * @invariants
 * - Renders stacked modals resolved from `ModalRegistry` using `<ModalShell />` (`@kobalte/core/dialog`).
 * - Instances are keyed by `instanceId`: a fresh entry object never remounts its modal, and an instance that
 *   leaves `stack` stays rendered with `open={false}` in its stack position until its own retained exit settles.
 *   Re-adding the same `instanceId` mid-exit reverses that exit; a stale exit never removes a reopened instance.
 * - Coordinates `WebView2` browser hiding via `isModalOverlayActive()` / `onModalOverlayActiveChange`; each
 *   shell keeps its overlay registration through its exit.
 * - Wraps every modal body in `<ErrorBoundaryCard />` so misbehaving modals never crash the shell.
 * @consumers `<WorkspaceShell />`, `ModalRegistry`, `AppShell.tsx`
 */
export function ModalHost(props: ModalHostProps): JSX.Element {
  const [portalMountEl, setPortalMountEl] = createSignal<HTMLDivElement>();
  const live = createMemo(
    () => new Map(props.stack.map((entry) => [entry.instanceId, entry] as const)),
  );
  // Last entry seen per instance, so an exiting modal keeps rendering its final payload.
  const lastEntries = new Map<string, ActiveModalEntry>();
  // Seeded from the initial stack: the render effect's first run executes inside this component's
  // owner, where Solid 2.0 forbids writing component-owned signals.
  const [renderedIds, setRenderedIds] = createSignal<readonly string[]>(
    untrack(() => props.stack.map((entry) => entry.instanceId)),
  );

  createRenderEffect(live, (current) => {
    for (const [id, entry] of current) lastEntries.set(id, entry);
    const prev = untrack(renderedIds);
    const added = [...current.keys()].filter((id) => !prev.includes(id));
    if (added.length > 0) setRenderedIds([...prev, ...added]);
  });

  const release = (id: string): void => {
    if (untrack(live).has(id)) return;
    lastEntries.delete(id);
    setRenderedIds((ids) => ids.filter((candidate) => candidate !== id));
  };

  createEffect(
    () => undefined,
    () => {
      const callback = props.onModalOverlayActiveChange;
      if (!callback) return;
      const unsubscribe = subscribeModalOverlayActive(callback);
      if (isModalOverlayActive()) {
        callback(true);
      }
      return unsubscribe;
    },
  );

  return (
    <div ref={setPortalMountEl} data-modal-host="true">
      <Show when={portalMountEl()} keyed>
        {(mountEl) => (
          <For each={renderedIds()}>
            {(id) => {
              const open = (): boolean => live().has(id);
              const entry = (): ActiveModalEntry | undefined =>
                live().get(id) ?? lastEntries.get(id);
              const registration = () => {
                const current = entry();
                return current ? props.registry.get(current.modalId) : undefined;
              };
              createEffect(
                () => !open() && !registration(),
                (orphaned) => {
                  if (orphaned) release(id);
                },
              );
              return (
                <Show when={registration()} keyed>
                  {(reg) => {
                    const ModalBody = reg.component;
                    return (
                      <ModalShell
                        id={`modal-${id}`}
                        open={open()}
                        origin={entry()?.origin}
                        title={reg.title}
                        description={reg.description}
                        size={reg.size}
                        layout={reg.layout}
                        dismissible={reg.dismissible}
                        modal={reg.modal}
                        portalMount={mountEl}
                        closeLabel={props.closeLabel}
                        onClose={() => props.onClose(id)}
                        onExitComplete={() => release(id)}
                      >
                        <ErrorBoundaryCard title={`${reg.title} crashed`}>
                          <ModalBody
                            modalId={entry()?.modalId ?? reg.id}
                            payload={entry()?.payload}
                            onClose={() => props.onClose(id)}
                          />
                        </ErrorBoundaryCard>
                      </ModalShell>
                    );
                  }}
                </Show>
              );
            }}
          </For>
        )}
      </Show>
    </div>
  );
}
