/** Whether `target` is a field being typed in. */
export const isTextField = (target: Element | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA"].includes(target.tagName));

/** An open dropdown or popover (the focus is in it): what is picked belongs to the region it was opened for. */
export const isPicking = (target: Element | null): boolean => {
  if (target?.closest('[role="dialog"]')) return true;
  try {
    return !!target?.matches("select:open");
  } catch {
    return false; // jsdom doesn't know :open
  }
};

/**
 * Whether a key press belongs to the control it happened in, so the app's
 * window-wide shortcuts (Space = play, Delete = remove the selected region or
 * strip, arrows = nudge, Ctrl+Z …) must leave it alone:
 *  - text fields and controls that use Space / arrow keys themselves (incl. ARIA
 *    widgets like Radix sliders);
 *  - anything inside an open dialog: its keys (Escape closes it, Space presses
 *    its buttons) must not also edit the show behind it;
 *  - anything while the Settings page covers the show.
 */
export const isTypingTarget = (target: EventTarget | null): boolean =>
  !!document.querySelector("[data-settings-page]") ||
  (target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName) ||
      !!target.closest(
        '[role="slider"], [role="combobox"], [role="listbox"], [role="menu"], [role="textbox"], ' +
          '[role="dialog"], [role="alertdialog"]'
      )));
