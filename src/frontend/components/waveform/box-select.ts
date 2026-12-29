import type WaveSurfer from "wavesurfer.js";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import type { viewEdge } from "./view-edge";

/** Pointer travel (px) before a drag on the waveform becomes a selection box. */
const BOX_SELECT_MIN_PX = 4;

/**
 * Box selection: drag on the waveform outside the regions, like a desktop.
 * The regions the box touches get selected (Ctrl: added to the selection). The
 * waveform lives in a shadow root, so the target is found on the composed path.
 * The box's start is kept as song time, so it stays on the song while the view scrolls.
 */
export function boxSelect(
  ws: WaveSurfer,
  regionsPlugin: RegionsPlugin,
  { timeAtX, scrollAtEdge }: ReturnType<typeof viewEdge>
) {
  let box: {
    t: number;
    y: number;
    el: HTMLDivElement | null;
    ctrl: boolean;
    /** The pointer now (viewport). */
    px: number;
    py: number;
  } | null = null;
  let boxFrame = 0;
  const isRegionPart = (n: EventTarget) =>
    n instanceof Element &&
    !!n
      .getAttribute("part")
      ?.split(" ")
      .some((p) => p.startsWith("region"));
  const boxDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const path = e.composedPath();
    if (!path.includes(ws.getWrapper()) || path.some(isRegionPart)) return;
    const t = timeAtX(e.clientX);
    box = {
      t,
      y: e.clientY,
      el: null,
      ctrl: e.ctrlKey || e.metaKey,
      px: e.clientX,
      py: e.clientY
    };
  };
  const boxRect = (b: NonNullable<typeof box>) => {
    // the start where its song time is now; clipped to the visible waveform
    const wrap = ws.getWrapper().getBoundingClientRect();
    const fromX = wrap.left + (b.t / (ws.getDuration() || 1)) * wrap.width;
    const view = ws.getWrapper().parentElement!.getBoundingClientRect();
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const x1 = clamp(Math.min(fromX, b.px), view.left, view.right);
    const x2 = clamp(Math.max(fromX, b.px), view.left, view.right);
    const y1 = clamp(Math.min(b.y, b.py), view.top, view.bottom);
    const y2 = clamp(Math.max(b.y, b.py), view.top, view.bottom);
    return { left: x1, top: y1, right: x2, bottom: y2 };
  };
  const drawBox = () => {
    if (!box?.el) return;
    const r = boxRect(box);
    Object.assign(box.el.style, {
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${r.right - r.left}px`,
      height: `${r.bottom - r.top}px`
    });
  };
  /** Held at the view's edge, the box scrolls the song along (like a dragged region). */
  const boxScroll = () => {
    boxFrame = 0;
    if (!box?.el) return;
    if (scrollAtEdge(box.px)) drawBox();
    boxFrame = requestAnimationFrame(boxScroll);
  };
  const boxMove = (e: PointerEvent) => {
    if (!box) return;
    if (!box.el) {
      if (Math.hypot(e.clientX - box.px, e.clientY - box.py) < BOX_SELECT_MIN_PX) return;
      box.el = document.createElement("div");
      box.el.className = "fixed z-50 border pointer-events-none border-primary bg-primary/15";
      document.body.appendChild(box.el);
      boxFrame ||= requestAnimationFrame(boxScroll);
    }
    box.px = e.clientX;
    box.py = e.clientY;
    drawBox();
  };
  const boxUp = (e: PointerEvent) => {
    const done = box;
    box = null;
    cancelAnimationFrame(boxFrame);
    boxFrame = 0;
    if (!done?.el) return;
    done.el.remove();
    done.px = e.clientX;
    done.py = e.clientY;
    const r = boxRect(done);
    const hit = regionsPlugin
      .getRegions()
      .filter((region) => {
        const b = region.element?.getBoundingClientRect();
        return b && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top;
      })
      .sort((a, b) => a.start - b.start);
    const store = useWavesurferStore.getState();
    const ids = done.ctrl
      ? [...new Set([...store.selectedIds, ...hit.map((h) => h.id)])]
      : hit.map((h) => h.id);
    const primary = hit[0] ?? (done.ctrl ? store.selectedRegion : null);
    store.setSelection(primary, ids);
    // the release must not seek like a click (no click follows a release elsewhere)
    const swallow = (c: MouseEvent) => c.stopPropagation();
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
  };
  window.addEventListener("pointerdown", boxDown, true);
  window.addEventListener("pointermove", boxMove, true);
  window.addEventListener("pointerup", boxUp, true);

  return {
    isDrawn: () => !!box?.el,
    dispose: () => {
      window.removeEventListener("pointerdown", boxDown, true);
      window.removeEventListener("pointermove", boxMove, true);
      window.removeEventListener("pointerup", boxUp, true);
      box?.el?.remove();
      cancelAnimationFrame(boxFrame);
    }
  };
}
