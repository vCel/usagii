export { type ActiveModalEntry, ModalHost, type ModalHostProps } from './ModalHost';
export { ModalShell, type ModalShellProps } from './ModalShell';
export {
  doesAnyPopoverOverlapRect,
  getOverlappingPopoverCutouts,
  hasUntrackedPopoverOverlay,
  isAnyOverlayActive,
  isModalOverlayActive,
  isPopoverOverlayActive,
  notifyPopoverGeometryChanged,
  type PopoverCutoutRect,
  registerPopoverOverlayElement,
  resetModalOverlayState,
  setModalOverlayActive,
  setPopoverOverlayActive,
  subscribeModalOverlayActive,
} from './modal-overlay-bridge';
