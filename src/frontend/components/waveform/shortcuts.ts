import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { toast } from "sonner";
import type WaveSurfer from "wavesurfer.js";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import { pluginOn } from "../../plugins/use-plugin";
import { heardDecks, useDjStore } from "../../store/dj.store";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { lastPointerArea, pointRemoved } from "../../utils/pointer-area";
import { redo, undo } from "../../utils/region-history";
import { formatSongTime } from "../../utils/region-span";
import { isTypingTarget } from "../../utils/shortcut-target";
import type { focusLoop } from "./focus-loop";
import type { regionCopies } from "./region-copies";
import type { regionDrag } from "./region-drag";
import type { regionEdits } from "./region-edits";
import type { regionNudge } from "./region-nudge";
import type { regionSelection } from "./region-selection";

const logError = (err: unknown) => console.error(err);

interface Parts {
  songId: string;
  heardTimeMs: () => number;
  loop: ReturnType<typeof focusLoop>;
  selection: ReturnType<typeof regionSelection>;
  edits: ReturnType<typeof regionEdits>;
  copies: ReturnType<typeof regionCopies>;
  drag: ReturnType<typeof regionDrag>;
  nudgeRegion: ReturnType<typeof regionNudge>;
}

/** The timeline's keys (space, undo, copy, delete, split, loop, arrows). Returns the cleanup. */
export function timelineShortcuts(
  ws: WaveSurfer,
  regionsPlugin: RegionsPlugin,
  { songId, heardTimeMs, loop, selection, edits, copies, drag, nudgeRegion }: Parts
): () => void {
  const { toggleLoop, stopLoop } = loop;
  const { deleteRegion, deleteRegions } = edits;
  const { selectedData, placeCopies, splitAtPlayhead } = copies;
  const { setSelectedRegion } = useWavesurferStore.getState();
  const handleKeyDown = (e: KeyboardEvent) => {
    // prevented: the bar between timeline and stage took the arrow key
    if (e.defaultPrevented || isTypingTarget(e.target)) return;
    if (drag.isActive() && e.code === "Escape") {
      e.preventDefault();
      drag.cancel();
      return;
    }
    // a region is in the hand: only its release puts it on a free lane, an edit before that saves it over another
    if (drag.isActive() && e.code !== "Space") return;
    // Undo: Ctrl+Z / Cmd+Z. Redo: Ctrl+Y / Cmd+Y, or with Shift+Z. By key, not
    // physical position, so Z/Y follow the keyboard layout (QWERTZ).
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === "z" || key === "y") {
        e.preventDefault();
        // after a click on the stage: not a region edit the DJ isn't looking at
        if (lastPointerArea() === "stage")
          toast("Ctrl+Z works on the timeline: click there first", {
            id: "undo-on-stage",
            description: "A strip or object removed here comes back with Undo in its message."
          });
        else if (key === "y" || e.shiftKey) redo();
        else undo();
        return;
      }
      // every region, not the texts of the window (the browser's own Ctrl+A)
      if (key === "a") {
        e.preventDefault();
        const all = regionsPlugin.getRegions();
        if (!all.length || lastPointerArea() === "stage") return;
        const { selectedRegion, setSelection } = useWavesurferStore.getState();
        setSelection(
          selectedRegion ?? all[0],
          all.map((r) => r.id)
        );
        return;
      }
      // copy / paste / duplicate the selected regions (paste at the playhead)
      const chosen = selectedData();
      if (key === "c" && chosen.length) {
        e.preventDefault();
        copies.copyRegions(chosen);
        toast(
          chosen.length > 1 ? `Copied ${chosen.length} regions` : `Copied "${chosen[0].label}"`
        );
        return;
      }
      if (key === "v" && copies.hasCopies()) {
        e.preventDefault();
        copies.pasteCopies();
        return;
      }
      if (key === "d" && chosen.length) {
        e.preventDefault();
        placeCopies(chosen, Math.max(...chosen.map((r) => r.endMs)));
        return;
      }
    }
    const selected = useWavesurferStore.getState().selectedRegion;
    switch (e.code) {
      case "Space":
        e.preventDefault();
        // DJ mode: rekordbox plays, this player follows it
        if (!e.repeat && !useDjStore.getState().enabled) ws.playPause();
        break;
      case "Delete":
      case "Backspace":
        // not after a click on the stage: there Delete removes the selected strip
        // nor after one that removed a curve's point: the region goes only once clicked again
        if (selected && !e.repeat && !pointRemoved() && lastPointerArea() !== "stage") {
          const ids = useWavesurferStore.getState().selectedIds;
          if (ids.length > 1) deleteRegions(ids);
          else deleteRegion(selected);
        }
        break;
      case "Escape":
        stopLoop();
        setSelectedRegion(null);
        break;
      case "KeyS":
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        if (!e.repeat) splitAtPlayhead(e.shiftKey);
        break;
      case "KeyL":
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        if (!e.repeat) toggleLoop(selected);
        break;
      case "KeyM": {
        // "feels off": mark this moment with what is on air, for fixing the generator
        if (e.ctrlKey || e.metaKey || e.altKey || !pluginOn("show-feedback")) return;
        e.preventDefault();
        if (e.repeat) return;
        const mark = async (songId: string, ms: number, title = "") => {
          await trpcClient.ledAddOffMark.mutate({ songId, ms });
          queryClient.invalidateQueries({ queryKey: trpc.ledOffMarks.queryKey({ songId }) });
          toast(`Marked ${formatSongTime(ms)} ${title && `of ${title} `}as off`);
        };
        // DJ mode: the strips show the decks heard, not only the song open here (deck 1)
        const heard = heardDecks();
        for (const deck of heard)
          queryClient
            .fetchQuery(trpc.getSong.queryOptions({ ID: deck.songId }, { staleTime: Infinity }))
            .then((s) =>
              mark(deck.songId, Math.max(0, deck.timeMs - s.encoderDelayMs), s.Title ?? "")
            )
            .catch(logError);
        if (!heard.length)
          mark(songId, ws.isPlaying() ? heardTimeMs() : ws.getCurrentTime() * 1000).catch(logError);
        break;
      }
      case "ArrowLeft":
      case "ArrowRight":
        // not after a click on the stage, like Delete
        if (lastPointerArea() === "stage") return;
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          selection.selectNeighbour(e.code === "ArrowLeft" ? -1 : 1);
          return;
        }
        if (!selected) return;
        e.preventDefault();
        nudgeRegion(selected, e.code === "ArrowLeft" ? -1 : 1, e.shiftKey);
        break;
    }
  };

  window.addEventListener("keydown", handleKeyDown);
  return () => window.removeEventListener("keydown", handleKeyDown);
}
