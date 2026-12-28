/**
 * The app area (`data-area` attribute) the user last pressed in. Keyboard
 * shortcuts that exist in several areas (Delete removes a region on the timeline,
 * a strip on the stage) act only in the area the user is working in.
 */
let lastArea: string | null = null;

/** Drawn outside the area they were opened from: a press in them stays in that area. */
const FLOATING =
  '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"], ' +
  '[data-slot$="-overlay"], [data-sonner-toaster]';

/** The last Delete removed a curve's point: the next one must not take its region too. */
let removedPoint = false;
export const notePointRemoved = (): void => void (removedPoint = true);
/** Whether a curve's point was deleted and nothing pressed with the mouse since. */
export const pointRemoved = (): boolean => removedPoint;

window.addEventListener(
  "pointerdown",
  (e) => {
    removedPoint = false;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest(FLOATING)) return;
    lastArea = target?.closest("[data-area]")?.getAttribute("data-area") ?? null;
  },
  true
);

export const lastPointerArea = (): string | null => lastArea;
