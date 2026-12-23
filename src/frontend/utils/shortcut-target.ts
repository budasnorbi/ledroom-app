/** Whether `target` is a field being typed in. */
export const isTextField = (target: Element | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA"].includes(target.tagName));

/**
 * Whether a key press belongs to the control it happened in, so the app's
 * window-wide shortcuts (Space = play, Delete = remove the selected region or
 * strip, arrows = nudge, Ctrl+Z …) must leave it alone:
 *  - text fields and controls that use Space / arrow keys themselves (incl. ARIA
 *    widgets like Radix sliders);
 *  - anything inside an open dialog: its keys (Escape closes it, Space presses
 *    its buttons) must not also edit the show behind it.
 */
export const isTypingTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName) ||
    !!target.closest(
      '[role="slider"], [role="combobox"], [role="listbox"], [role="menu"], [role="textbox"], ' +
        '[role="dialog"], [role="alertdialog"]'
    ));
