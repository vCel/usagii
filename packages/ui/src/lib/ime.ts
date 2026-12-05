/**
 * IME composition guard for keydown handlers.
 */

export type KeyboardCompositionLike = Pick<KeyboardEvent, 'isComposing' | 'keyCode'>;

/**
 * Returns true while an IME composition session is active for this keydown event.
 * Checking `keyCode === 229` catches CJK IME confirmation frames where WebView/DOM
 * already flipped `isComposing` before the `Enter` keydown fires.
 */
export function isIMECompositionEvent(event: KeyboardCompositionLike): boolean {
  return Boolean(event.isComposing) || event.keyCode === 229;
}
