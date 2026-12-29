import type WaveSurfer from "wavesurfer.js";

/** Distance from the view edge (px) where dragging a region starts scrolling the view. */
const EDGE_SCROLL_ZONE_PX = 48;

/** Scroll speed (px per frame) with the pointer at, or past, the view edge. */
const EDGE_SCROLL_MAX_PX = 24;

/** Pointer positions on the scrolled song, and scrolling it from the view's edges. */
export function viewEdge(ws: WaveSurfer, setFollow: (on: boolean) => void) {
  /** Song time under a viewport x coordinate; the wrapper spans the whole (scrolled) song. */
  const timeAtX = (clientX: number) => {
    const rect = ws.getWrapper().getBoundingClientRect();
    return rect.width ? ((clientX - rect.left) / rect.width) * ws.getDuration() : 0;
  };

  /** Scrolls towards a pointer at `x` near the view's edges (faster the closer); true when it scrolled. */
  const scrollAtEdge = (x: number): boolean => {
    const view = ws.getWrapper().parentElement?.getBoundingClientRect();
    if (!view) return false;
    const intoLeft = view.left + EDGE_SCROLL_ZONE_PX - x;
    const intoRight = x - (view.right - EDGE_SCROLL_ZONE_PX);
    const depth = intoLeft > 0 ? -intoLeft : intoRight > 0 ? intoRight : 0;
    if (!depth) return false;
    const step =
      Math.sign(depth) *
      Math.ceil(
        (Math.min(Math.abs(depth), EDGE_SCROLL_ZONE_PX) / EDGE_SCROLL_ZONE_PX) * EDGE_SCROLL_MAX_PX
      );
    const scroll = ws.getScroll();
    ws.setScroll(scroll + step);
    if (ws.getScroll() === scroll) return false;
    setFollow(false);
    return true;
  };

  return { timeAtX, scrollAtEdge };
}
