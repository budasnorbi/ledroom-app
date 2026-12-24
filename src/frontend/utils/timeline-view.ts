import { useEffect, useState } from "react";
import type WaveSurfer from "wavesurfer.js";
import { useWavesurferStore } from "../store/wavesurfer.store";

/** Deepest zoom (px per second of audio), for the waveform and the curve lanes. */
export const MAX_PX_PER_SEC = 150;
/** Deepest zoom when fitting one region to the view (focus loop): short regions need more. */
export const FOCUS_MAX_PX_PER_SEC = 2000;
/** Zoom per wheel delta: one mouse-wheel notch (deltaY 100) zooms by 25 %. */
const ZOOM_PER_DELTA = Math.log(1.25) / 100;
/** Pixels per line for wheels that report deltaMode = lines. */
const LINE_DELTA_PX = 16;

/** Mapping between song time and x in views that follow the waveform's zoom and scroll. */
export interface TimelineView {
  ws: WaveSurfer;
  /** Visible width (px). */
  width: number;
  pxPerMs: number;
  toX: (songMs: number) => number;
  toSongMs: (x: number) => number;
}

/**
 * A point or handle of a curve lane is being dragged: the playhead must not select
 * another region (its lanes would replace the dragged one) nor scroll the view.
 * `hold` stops the player's follow-scroll (set by the player).
 */
export const curveDrag = {
  active: false,
  hold: null as ((on: boolean) => void) | null,
  set(on: boolean) {
    if (this.active === on) return;
    this.active = on;
    this.hold?.(on);
  }
};

/** The waveform's current time mapping; re-renders the caller on zoom, scroll and redraw. */
export function useTimelineView(): TimelineView | null {
  const ws = useWavesurferStore((s) => s.ws);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!ws) return;
    const bump = () => setTick((n) => n + 1);
    const subs = [ws.on("zoom", bump), ws.on("scroll", bump), ws.on("redraw", bump)];
    return () => subs.forEach((unsub) => unsub());
  }, [ws]);

  const duration = ws?.getDuration();
  if (!ws || !duration) return null;
  const pxPerMs = ws.getWrapper().scrollWidth / duration / 1000;
  const scroll = ws.getScroll();
  return {
    ws,
    width: ws.getWidth(),
    pxPerMs,
    toX: (songMs) => songMs * pxPerMs - scroll,
    // scroll and zoom of the moment it is asked: a drag keeps the function it started with
    toSongMs: (x) => ((x + ws.getScroll()) / ws.getWrapper().scrollWidth) * duration * 1000
  };
}

/** A zoom waiting for the next frame: its level and the song time kept under the pointer. */
interface PendingZoom {
  targetPx: number;
  anchorS: number;
  x: number;
}
const pendingZooms = new WeakMap<WaveSurfer, PendingZoom>();

/** Zoom actually drawn (px per second): fully zoomed out the song is stretched to fit. */
const drawnPxPerSec = (ws: WaveSurfer) =>
  Math.max(ws.options.minPxPerSec || 0, ws.getWidth() / ws.getDuration());

/**
 * Zoom the waveform (and every view aligned with it) around x, like scrolling
 * over the waveform itself. A zoom redraws the whole waveform and beat grid, so
 * wheel events are added up and applied at most once per animation frame.
 */
export function zoomAround(ws: WaveSurfer, x: number, deltaY: number, deltaMode = 0): void {
  const duration = ws.getDuration();
  if (deltaY === 0 || !duration) return;
  const delta = deltaMode === 1 ? deltaY * LINE_DELTA_PX : deltaY;
  const fitPx = ws.getWidth() / duration;
  // The drawn zoom and scroll are still the ones before any pending zoom.
  const px = drawnPxPerSec(ws);
  const pending = pendingZooms.get(ws);
  // Deeper than MAX_PX_PER_SEC only after a focus zoom: the wheel then zooms out
  // from there smoothly instead of jumping back to the limit.
  const maxPx = Math.max(MAX_PX_PER_SEC, pending?.targetPx ?? px);
  const targetPx = Math.max(
    fitPx,
    Math.min(maxPx, (pending?.targetPx ?? px) * Math.exp(-delta * ZOOM_PER_DELTA))
  );
  const anchorS = (ws.getScroll() + x) / px;
  if (pending) {
    Object.assign(pending, { targetPx, anchorS, x });
    return;
  }
  if (targetPx === px) return;
  const zoom: PendingZoom = { targetPx, anchorS, x };
  pendingZooms.set(ws, zoom);
  requestAnimationFrame(() => {
    pendingZooms.delete(ws);
    ws.zoom(zoom.targetPx);
    ws.setScroll(zoom.anchorS * zoom.targetPx - zoom.x);
  });
}
