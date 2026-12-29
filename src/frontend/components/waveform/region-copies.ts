import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { alignToBars, fitAutomation, fitPeriod } from "@backend/nest/features/led/automation";
import { withEffectName } from "@backend/nest/features/led/effect-names";
import { MAX_REGION_LAYER } from "@backend/nest/features/led/led.constants";
import { copyParent, linkTarget, promoteChildren } from "@backend/nest/features/led/region-links";
import { bpmOver, steadyTempo } from "@backend/nest/features/led/tempo";
import { toast } from "sonner";
import type WaveSurfer from "wavesurfer.js";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { isArrangementReview, isPlain } from "../../utils/arrangement-review";
import { clashes, freeLayer } from "../../utils/region-clash";
import { asOwnStep } from "../../utils/region-history";
import { splitRegion } from "../../utils/region-split";
import { showCatalog } from "../../utils/show-device";
import type { beatSnap } from "./beat-snap";
import { MIN_FREE_LENGTH_S, type regionEdits } from "./region-edits";

/** Regions copied with Ctrl+C (their data), pasted with Ctrl+V; kept across songs while the app runs. */
let regionClipboard: LedRegion[] = [];

/** Copy, paste, duplicate and split of the selected regions. */
export function regionCopies(
  ws: WaveSurfer,
  regionsPlugin: RegionsPlugin,
  songId: string,
  heardTimeMs: () => number,
  save: (region: LedRegion) => void,
  { snapTime, subdivisions }: ReturnType<typeof beatSnap>,
  { addRegion, settle, repack }: ReturnType<typeof regionEdits>
) {
  /** The selected regions' data, by time. */
  const selectedData = (): LedRegion[] => {
    const { selectedIds, ledRegions } = useWavesurferStore.getState();
    return selectedIds
      .map((id) => ledRegions[id])
      .filter((r): r is LedRegion => !!r)
      .sort((a, b) => a.startMs - b.startMs);
  };

  /**
   * Copies of regions (look, curves, name, strips, length) placed with their
   * first one at `desiredMs`, spacing kept; selected, saved and undoable (one
   * step). A copy over another region goes to a free layer. Effect cycles are
   * lined up with the bars where each copy lands. Every copy is linked to the
   * original (a copy of a linked copy too); unlink it with its link button.
   */
  const placeCopies = (sources: LedRegion[], desiredMs: number) => {
    if (isArrangementReview(songId) && !sources.every(isPlain)) {
      toast("Check the arrangement first: regions with effects can be pasted after that");
      return;
    }
    const store = useWavesurferStore.getState();
    const durationMs = ws.getDuration() * 1000;
    const first = Math.min(...sources.map((r) => r.startMs));
    const last = Math.max(...sources.map((r) => r.endMs));
    // the copies stay inside the song
    const offset = Math.max(-first, Math.min(durationMs - last, desiredMs - first));
    // pasted into a shorter song: what doesn't fit is left out, or cut at the song's end
    sources = sources.filter((r) => r.startMs + offset < durationMs);
    // copies of a group (two or more of it copied) form a new group of their own
    const newGroup = new Map<string, string>();
    for (const r of sources) {
      const together = sources.filter((s) => s.groupId === r.groupId).length > 1;
      if (r.groupId && together && !newGroup.has(r.groupId))
        newGroup.set(r.groupId, crypto.randomUUID());
    }
    // copied before the strip's effect list changed: numbers follow the names
    const names = showCatalog()?.effects;
    const copies: LedRegion[] = sources.map((r) => {
      const startMs = r.startMs + offset;
      const endMs = Math.min(durationMs, r.endMs + offset);
      const cut = endMs < r.endMs + offset;
      return {
        ...r,
        id: crypto.randomUUID(),
        groupId: r.groupId && newGroup.get(r.groupId),
        songId,
        // a copy is linked to the original (in its own song only; pasted into another,
        // or after its original was deleted, it is independent)
        parentId: r.songId === songId ? copyParent(r, store.ledRegions) : undefined,
        startMs,
        endMs,
        automation:
          cut && r.automation
            ? fitAutomation(r.automation, r, { startMs: r.startMs, endMs: endMs - offset })
            : r.automation,
        effect: alignToBars(
          // fitted again: pasted into a song with another tempo
          fitPeriod(
            names ? withEffectName(r.effect, names) : r.effect,
            endMs - startMs,
            bpmOver(store, { startMs, endMs })
          ),
          startMs,
          store.beatTimesMs,
          store.barTimesMs[0]
        )
      };
    });
    // each copy on a free layer, counting the copies placed before it: lower layers
    // first, so a copy stays above the ones its original is above
    const taken = { ...store.ledRegions };
    const placed: { copy: LedRegion; from: number }[] = [];
    const byLayer = copies
      .map((copy) => ({ copy, from: copy.layer ?? 0 }))
      .sort((a, b) => a.from - b.from);
    for (const { copy, from } of byLayer) {
      const under = placed.filter(
        (p) => p.from < from && clashes({ [p.copy.id]: p.copy }, { ...copy, layer: p.copy.layer })
      );
      const floor = Math.max(0, ...under.map((p) => (p.copy.layer ?? 0) + 1));
      const layer = freeLayer(taken, copy, floor);
      if (layer === null) {
        toast.error(`Every layer is taken there (${MAX_REGION_LAYER + 1} regions at once at most)`);
        return;
      }
      copy.layer = layer || undefined;
      taken[copy.id] = copy;
      placed.push({ copy, from });
    }
    const added = copies.map((copy) => {
      store.setLedRegion(copy);
      save(copy);
      return addRegion(copy.id, copy.startMs / 1000, copy.endMs / 1000);
    });
    useWavesurferStore.getState().setSelection(
      added[0],
      added.map((r) => r.id)
    );
  };

  /**
   * S: the selected regions under the playhead cut in two there, on the nearest beat
   * (finer when zoomed in; `exact`: right at the playhead). The light stays the same;
   * the second halves are selected. One undo step.
   */
  const splitAtPlayhead = (exact: boolean) => {
    const nowS = ws.isPlaying() ? heardTimeMs() / 1000 : ws.getCurrentTime();
    const atS = exact ? nowS : snapTime(nowS, false, subdivisions());
    const atMs = atS * 1000;
    const least = MIN_FREE_LENGTH_S * 1000;
    const cut = selectedData().filter((r) => atMs - r.startMs >= least && r.endMs - atMs >= least);
    if (!cut.length) {
      toast("Nothing to split: select a region and put the playhead inside it", {
        id: "split",
        description: exact ? undefined : "The cut goes on the nearest beat; Shift+S cuts exactly."
      });
      return;
    }
    const { bpm, tempo } = useWavesurferStore.getState();
    const songTempo = tempo ?? (bpm ? steadyTempo(60000 / bpm) : null);
    const halves = cut.map((r) => splitRegion(r, atMs, songTempo, crypto.randomUUID()));
    let unlinked = cut.some((r) => r.parentId);
    // copied before the split: pasted whole, not linked to the first half
    regionClipboard = regionClipboard.map((r) =>
      cut.some((c) => c.id === linkTarget(r))
        ? { ...r, id: crypto.randomUUID(), parentId: undefined }
        : r
    );
    asOwnStep(() => {
      const store = useWavesurferStore.getState();
      const next = { ...store.ledRegions };
      const changed: LedRegion[] = [];
      const put = (r: LedRegion) => {
        next[r.id] = r;
        changed.push(r);
      };
      // second halves first: the strip has something to play when the playhead is past the cut
      for (const [left, right] of halves) [right, left].forEach(put);
      // the copies of a split original keep the whole look: one of them is their original now
      for (const r of cut) {
        const copies = promoteChildren(Object.values(next), r.id);
        if (copies.length) unlinked = true;
        copies.forEach(put);
      }
      store.setLedRegions(next);
      // originals first: the backend plays no copy whose original it doesn't have yet
      changed.sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId));
      for (const r of changed) save(r);
      const added = halves.map(([left, right]) => {
        const region = regionsPlugin.getRegions().find((r) => r.id === left.id);
        region?.setOptions({ start: left.startMs / 1000, end: atS });
        if (region) settle(region);
        return addRegion(right.id, atS, right.endMs / 1000);
      });
      repack();
      useWavesurferStore.getState().setSelection(
        added[0],
        added.map((r) => r.id)
      );
    });
    if (unlinked) toast("Split: both halves have their own look now, not linked to the copies");
  };

  return {
    selectedData,
    placeCopies,
    splitAtPlayhead,
    copyRegions: (regions: LedRegion[]) => {
      regionClipboard = regions;
    },
    hasCopies: () => regionClipboard.length > 0,
    /** Pastes the copied regions at the playhead. */
    pasteCopies: () => placeCopies(regionClipboard, snapTime(ws.getCurrentTime(), false) * 1000)
  };
}
