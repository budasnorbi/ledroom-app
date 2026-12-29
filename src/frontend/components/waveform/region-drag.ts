import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { alignToBars, fitAutomation, fitPeriod } from "@backend/nest/features/led/automation";
import { bpmOver } from "@backend/nest/features/led/tempo";
import { toast } from "sonner";
import type WaveSurfer from "wavesurfer.js";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import type { Region } from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { clashes } from "../../utils/region-clash";
import { laneAtY, laneCount } from "../../utils/region-lanes";
import type { beatSnap } from "./beat-snap";
import { MIN_FREE_LENGTH_S, type regionEdits } from "./region-edits";
import type { regionSelection } from "./region-selection";
import type { viewEdge } from "./view-edge";

interface Gesture {
  region: Region;
  side?: "start" | "end";
  length: number;
  bars: boolean;
  /** Beat subdivisions snapped to (1, 2 or 4), picked from the zoom when the gesture began. */
  div: number;
  /** Pointer time at grab minus the region start / end it was grabbed with. */
  grabStart: number;
  grabEnd: number;
  /** The region's data when the gesture began; curves are refitted from it while dragging. */
  data: LedRegion | undefined;
  /** The other selected regions, moved along by the same offset (moving a selection). */
  group: { region: Region; before: { start: number; end: number }; data?: LedRegion }[];
}

interface Parts {
  beatInterval: number;
  holdAutoScroll: (on: boolean) => void;
  snap: ReturnType<typeof beatSnap>;
  edge: ReturnType<typeof viewEdge>;
  selection: ReturnType<typeof regionSelection>;
  edits: ReturnType<typeof regionEdits>;
}

/**
 * Live snapping while regions are dragged or resized.
 * The plugin moves a region by adding each pointer delta to its *current* position, and it
 * drops moves that would cross the edges. Snapping that position would swallow small deltas,
 * and dropped moves would leave the region offset from the cursor. Instead the unsnapped
 * position is derived from the pointer itself (time under the cursor minus the grab offset),
 * and the plugin's update is only used as the trigger to apply the snapped result.
 */
export function regionDrag(
  ws: WaveSurfer,
  regionsPlugin: RegionsPlugin,
  { beatInterval, holdAutoScroll, snap, edge, selection, edits }: Parts
) {
  const { snapTime, isZoomedOut, subdivisions } = snap;
  const { timeAtX, scrollAtEdge } = edge;
  const { selectRegion, groupOf, pickByHand } = selection;
  const { persistRegion, settled, settle, saveNow, putBack, repack } = edits;
  let gesture: Gesture | null = null;
  /** The gesture the last release ended, until the plugin's region-updated takes it. */
  let finished: Gesture | null = null;
  /** A selection was just moved: the release's click must not collapse the selection. */
  let groupMoved = false;
  /** Shift bypasses snapping for fine placement. */
  let freeSnap = false;
  let pointerX = 0;
  let pointerY = 0;
  let pointerId = 0;
  let downTime = 0;
  let edgeScrollFrame = 0;

  // The plugin's own follow-scroll runs on every drag update and, once a region is wider than
  // the view (zoomed in), flips between its two edges. With the pointer-based position above,
  // each of those scrolls shifts the song under the cursor and the region jumps. Edge scrolling
  // is driven by the pointer instead (see `edgeScroll`).
  (regionsPlugin as unknown as { adjustScroll: (region: Region) => void }).adjustScroll = () => {};

  /** Recompute the dragged region from the pointer and apply the snapped result. */
  const applyGesture = () => {
    if (!gesture) return;
    const { region, side, length, bars, div, grabStart, grabEnd } = gesture;
    const duration = ws.getDuration();
    const pointerTime = timeAtX(pointerX);
    const snap = (t: number) => (freeSnap ? t : snapTime(t, bars, div));
    const minLength = freeSnap ? MIN_FREE_LENGTH_S : beatInterval * (bars ? 4 : 1 / div);
    const before = settled.get(region) ?? { start: region.start, end: region.end };

    // regions may go over each other (the dropped one goes to a free layer, see persistRegion)
    let start = before.start;
    let end = before.end;
    if (!side) {
      // a moved selection stays inside the song as a whole
      const spans = [before, ...gesture.group.map((g) => g.before)];
      const lo = before.start - Math.min(...spans.map((s) => s.start));
      const hi = Math.max(...spans.map((s) => s.end)) - before.end;
      start = Math.max(lo, Math.min(snap(pointerTime - grabStart), duration - length - hi));
      end = start + length;
      const delta = start - before.start;
      const store = useWavesurferStore.getState();
      for (const g of gesture.group) {
        g.region.setOptions({ start: g.before.start + delta, end: g.before.end + delta });
        if (!g.data) continue;
        const startMs = (g.before.start + delta) * 1000;
        store.setLedRegion({
          ...g.data,
          startMs,
          endMs: (g.before.end + delta) * 1000,
          effect: alignToBars(g.data.effect, startMs, store.beatTimesMs, store.barTimesMs[0])
        });
      }
    } else if (side === "start") {
      start = Math.max(0, Math.min(snap(pointerTime - grabStart), end - minLength));
    } else {
      end = Math.min(duration, Math.max(snap(pointerTime - grabEnd), start + minLength));
    }

    // the plugin may have clamped the region there itself: the stored one follows then too
    const stored = gesture.data && useWavesurferStore.getState().ledRegions[region.id];
    const same = (ms: number, s: number) => Math.abs(ms - s * 1000) < 0.5;
    const isStored = !stored || (same(stored.startMs, start) && same(stored.endMs, end));
    if (start === region.start && end === region.end && isStored) return;
    region.setOptions({ start, end });
    // Move the region's curves along while dragging (saved once on release).
    if (gesture.data) {
      const data = gesture.data;
      const next: LedRegion = { ...data, startMs: start * 1000, endMs: end * 1000 };
      if (data.automation) {
        next.automation = fitAutomation(data.automation, data, next);
      }
      const store = useWavesurferStore.getState();
      next.effect = fitPeriod(next.effect, next.endMs - next.startMs, bpmOver(store, next));
      next.effect = alignToBars(next.effect, next.startMs, store.beatTimesMs, store.barTimesMs[0]);
      store.setLedRegion(next);
    }
  };

  const edgeScroll = () => {
    edgeScrollFrame = 0;
    if (!gesture) return;
    if (scrollAtEdge(pointerX)) applyGesture();
    edgeScrollFrame = requestAnimationFrame(edgeScroll);
  };

  // Playback follow-scroll would also move the song under a still cursor, so it is held off
  // while a gesture is active.
  const beginGesture = (next: Gesture) => {
    if (!gesture) holdAutoScroll(true);
    gesture = next;
    pickByHand(next.region.id);
    edgeScrollFrame ||= requestAnimationFrame(edgeScroll);
    const { selectedIds, setSelection } = useWavesurferStore.getState();
    // moving one of several selected regions: the selection stays, this one shown in the editor
    if (next.group.length) setSelection(next.region, selectedIds);
    else selectRegion(next.region);
  };

  const endGesture = () => {
    if (gesture) holdAutoScroll(false);
    // the window's pointerup ends it before the plugin reports the release: kept for that
    if (gesture) finished = gesture;
    gesture = null;
    cancelAnimationFrame(edgeScrollFrame);
    edgeScrollFrame = 0;
  };

  const handlePointerDown = (e: PointerEvent) => {
    endGesture();
    finished = null;
    groupMoved = false;
    freeSnap = e.shiftKey;
    pointerX = e.clientX;
    pointerY = e.clientY;
    pointerId = e.pointerId;
    downTime = timeAtX(e.clientX);
  };
  /** Another window took over (Alt+Tab): the release goes there, so the held region is let go now. */
  const handleBlur = () => {
    if (!gesture) return;
    const at = { pointerId, clientX: pointerX, clientY: pointerY, bubbles: true };
    document.dispatchEvent(new PointerEvent("pointerup", at));
  };
  let cancelled = false;
  const swallowClick = (e: Event) => e.stopPropagation();
  /** Escape: the region (or edge) in the hand goes back to where it was. */
  const cancelGesture = () => {
    cancelled = true;
    handleBlur();
    cancelled = false;
    // the button is still down: its release is no click on the song
    document.addEventListener("click", swallowClick, { capture: true, once: true });
    const next = () => document.removeEventListener("click", swallowClick, true);
    document.addEventListener("pointerdown", next, { capture: true, once: true });
  };
  const handlePointerMove = (e: PointerEvent) => {
    freeSnap = e.shiftKey;
    pointerX = e.clientX;
    pointerY = e.clientY;
  };

  /** The layer of the lane under the pointer (where a dragged region is dropped). */
  const laneUnderPointer = () => {
    const rect = ws.getWrapper().getBoundingClientRect();
    const rows = laneCount(useWavesurferStore.getState().ledRegions);
    return rect.height ? laneAtY((pointerY - rect.top) / rect.height, rows) : 0;
  };

  regionsPlugin.on("region-update", (region, side) => {
    if (gesture?.region !== region) {
      const before = settled.get(region) ?? { start: region.start, end: region.end };
      // grabbing a grouped region that isn't selected moves its whole group
      const members = groupOf(region.id);
      if (!side && members.length > 1) {
        const { selectedIds: now, setSelection } = useWavesurferStore.getState();
        if (!now.includes(region.id)) setSelection(region, members);
      }
      const { selectedIds, ledRegions } = useWavesurferStore.getState();
      const group =
        !side && selectedIds.length > 1 && selectedIds.includes(region.id)
          ? regionsPlugin
              .getRegions()
              .filter((r) => r !== region && selectedIds.includes(r.id))
              .map((r) => ({
                region: r,
                before: settled.get(r) ?? { start: r.start, end: r.end },
                data: ledRegions[r.id]
              }))
          : [];
      beginGesture({
        region,
        side,
        length: before.end - before.start,
        bars: isZoomedOut(),
        div: subdivisions(),
        grabStart: downTime - before.start,
        grabEnd: downTime - before.end,
        data: ledRegions[region.id],
        group
      });
    }
    applyGesture();
  });

  regionsPlugin.on("region-updated", (region) => {
    if (gesture?.region === region) endGesture();
    const ended = finished?.region === region ? finished : null;
    finished = null;
    const original = ended?.data;
    const group = ended?.group ?? [];
    const before = settled.get(region);
    if (cancelled) return putBack([{ region, before, data: original }, ...group]);
    // one region moved (not resized): it goes to the lane it was dropped in, when free there
    const store = useWavesurferStore.getState();
    const current = store.ledRegions[region.id];
    const lane = ended && !ended.side && !group.length ? laneUnderPointer() : null;
    const toLane = current && lane !== null && lane !== (current.layer ?? 0);
    if (!toLane && before && before.start === region.start && before.end === region.end) {
      // an editor's delayed save may have stored where it was in the middle of the drag
      if (ended) saveNow([region, ...group.map((g) => g.region)]);
      return;
    }
    if (toLane) store.setLedRegion({ ...current, layer: lane || undefined });
    groupMoved = group.length > 0;
    if (![region, ...group.map((g) => g.region)].every((r) => persistRegion(r)))
      putBack([{ region, before, data: original }, ...group]);
    else repack();
    // dropped on a lane that is taken there: say by what (it went to a free lane)
    const placed = useWavesurferStore.getState().ledRegions[region.id];
    if (toLane && placed && (placed.layer ?? 0) !== lane) {
      const blocker = Object.values(useWavesurferStore.getState().ledRegions).find(
        (r) => r.id !== region.id && clashes({ [r.id]: r }, { ...placed, layer: lane })
      );
      if (blocker) toast(`Lane ${lane + 1} is taken there by "${blocker.label || "a region"}"`);
    }
    settle(region);
    for (const g of group) settle(g.region);
  });

  window.addEventListener("pointerdown", handlePointerDown, true);
  window.addEventListener("pointermove", handlePointerMove, true);
  window.addEventListener("pointerup", endGesture, true);
  window.addEventListener("pointercancel", endGesture, true);
  window.addEventListener("blur", handleBlur);

  return {
    isActive: () => !!gesture,
    cancel: cancelGesture,
    /** The last release moved a selection. */
    movedGroup: () => groupMoved,
    dispose: () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointermove", handlePointerMove, true);
      window.removeEventListener("pointerup", endGesture, true);
      window.removeEventListener("pointercancel", endGesture, true);
      window.removeEventListener("blur", handleBlur);
      endGesture();
    }
  };
}
