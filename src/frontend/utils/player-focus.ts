/** id of the focusable element around the waveform player (App.tsx). */
export const PLAYER_FOCUS_ID = "waveform-player";

/**
 * Give keyboard focus back to the waveform player, so its shortcuts (Space =
 * play/pause, arrows = nudge, …) work again instead of typing into the input that
 * had focus. Deferred a frame: comboboxes put focus back on their input after
 * a pick.
 */
export function focusPlayer(): void {
  requestAnimationFrame(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    document.getElementById(PLAYER_FOCUS_ID)?.focus({ preventScroll: true });
  });
}
