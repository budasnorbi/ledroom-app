import type WaveSurfer from "wavesurfer.js";
import { zoomAround } from "../../utils/timeline-view";

/**
 * Playhead follow (wavesurfer `autoScroll`). Following the playhead fights the user:
 * after zooming at the mouse or scrolling away, the next playback frame throws the
 * view back to the playhead. Like a DAW, a manual zoom/scroll detaches the view; it
 * re-attaches once the playhead is visible again, or on play/seek. Drags (regions,
 * minimap) also hold it off. `ws.options` is the object the renderer reads;
 * `ws.setOptions` would re-render the whole waveform.
 *
 * Vertical wheel over `container` zooms around the pointer (animated, shared with the
 * curve lanes); horizontal wheel / trackpad scrolling stays native scroll. Both detach
 * the view.
 */
export function viewFollow(ws: WaveSurfer, container: HTMLElement) {
  let follow = true;
  let holdFollow = 0;
  const applyFollow = () => (ws.options.autoScroll = follow && holdFollow === 0);
  const setFollow = (on: boolean) => {
    follow = on;
    applyFollow();
  };
  const holdAutoScroll = (on: boolean) => {
    holdFollow = Math.max(0, holdFollow + (on ? 1 : -1));
    applyFollow();
  };
  const playheadVisible = () => {
    const x = (ws.getCurrentTime() / (ws.getDuration() || 1)) * ws.getWrapper().scrollWidth;
    const left = ws.getScroll();
    return x >= left && x <= left + ws.getWidth();
  };

  ws.on("zoom", () => setFollow(false));
  ws.on("play", () => setFollow(true));
  ws.on("seeking", () => setFollow(true));
  ws.on("timeupdate", () => {
    // Not during a drag: the view may sweep over the playhead on its way elsewhere, and
    // re-attaching then would throw it back to the playhead on release.
    if (!follow && holdFollow === 0 && playheadVisible()) setFollow(true);
  });
  const handleWheel = (e: WheelEvent) => {
    setFollow(false);
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    const view = ws.getWrapper().parentElement?.getBoundingClientRect();
    if (view) zoomAround(ws, e.clientX - view.left, e.deltaY, e.deltaMode);
  };
  container.addEventListener("wheel", handleWheel, { passive: false });

  return {
    setFollow,
    holdAutoScroll,
    dispose: () => container.removeEventListener("wheel", handleWheel)
  };
}
