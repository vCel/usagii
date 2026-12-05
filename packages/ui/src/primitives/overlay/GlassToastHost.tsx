import {
  dismissToast,
  GlobalToastStack,
  spawnToast,
  type ToastTone,
} from '../../components/primitives/shared';

/** Imperative controller for spawning and dismissing notifications in {@link GlassToastHost}. */
export interface ToastController {
  readonly show: typeof spawnToast;
  readonly info: (message: string, actionLabel?: string, onAction?: () => void) => number;
  readonly success: (message: string, actionLabel?: string, onAction?: () => void) => number;
  readonly warning: (message: string, actionLabel?: string, onAction?: () => void) => number;
  readonly error: (message: string, actionLabel?: string, onAction?: () => void) => number;
  readonly dismiss: typeof dismissToast;
}

/**
 * @primitive toast
 * @invariants
 * - Imperative facade over `<GlassToastHost />` enforcing the 3-toast cap and flat glass toast surface.
 * - Zero `features/*` or domain imports; safe to invoke from any feature or command handler.
 * @consumers Composer attachments, clipboard actions, settings save feedback, dev ComponentKitShowcase
 */
export const toast: ToastController = {
  show: spawnToast,
  info: (message, actionLabel, onAction) => spawnToast('info', message, actionLabel, onAction),
  success: (message, actionLabel, onAction) =>
    spawnToast('success', message, actionLabel, onAction),
  warning: (message, actionLabel, onAction) =>
    spawnToast('warning', message, actionLabel, onAction),
  error: (message, actionLabel, onAction) => spawnToast('error', message, actionLabel, onAction),
  dismiss: dismissToast,
};

/**
 * @primitive GlassToastHost
 * @invariants
 * - Bottom-right flat glass toast viewport capped at 3 visible notifications with hover-to-pause progress bar.
 * @consumers Root `<WorkspaceShell />`, session error/status notifications, `toast` controller
 */
export const GlassToastHost = GlobalToastStack;

export { dismissToast, spawnToast, type ToastTone };
