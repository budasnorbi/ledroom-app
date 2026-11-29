/**
 * The app area (`data-area` attribute) the user last pressed in. Keyboard
 * shortcuts that exist in several areas (Delete removes a region on the timeline,
 * a strip on the stage) act only in the area the user is working in.
 */
let lastArea: string | null = null;

window.addEventListener(
  "pointerdown",
  (e) => {
    const target = e.target instanceof Element ? e.target : null;
    lastArea = target?.closest("[data-area]")?.getAttribute("data-area") ?? null;
  },
  true
);

export const lastPointerArea = (): string | null => lastArea;
