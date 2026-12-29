import { useQuery } from "@tanstack/react-query";
import type { Region as LedRegion, Rgb } from "@backend/nest/features/led/led.types";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { alignToBars, fitAutomation, fitPeriod } from "@backend/nest/features/led/automation";
import { bpmOver, steadyTempo, tempoOf } from "@backend/nest/features/led/tempo";
import { withEffectName } from "@backend/nest/features/led/effect-names";
import { isArrangementReview, isPlain } from "../utils/arrangement-review";
import { MAX_REGION_LAYER } from "@backend/nest/features/led/led.constants";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { FC, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import WaveSurfer from "wavesurfer.js";
import Minimap from "wavesurfer.js/dist/plugins/minimap.js";
import Regions, { Region } from "wavesurfer.js/dist/plugins/regions.js";
import WebAudioPlayer from "wavesurfer.js/dist/webaudio.js";
import { useThemeStore } from "../store/theme.store";
import { formatSongTime } from "../utils/region-span";
import { pluginOn } from "../plugins/use-plugin";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { heardDecks, useDjStore } from "../store/dj.store";
import { curveDrag } from "../utils/timeline-view";
import { lastPointerArea, pointRemoved } from "../utils/pointer-area";
import { isPicking, isTextField, isTypingTarget } from "../utils/shortcut-target";
import {
  asOwnStep,
  redo,
  replaceRegions,
  resetHistory,
  setHistoryApplier,
  stopHistory,
  undo,
  undoOfLast,
  unrecorded,
  isEditing,
  isHeld
} from "../utils/region-history";
import { bankPalette } from "../utils/effect-bank";
import { useSongColors } from "../utils/use-song-main-color";
import { hsvToRgb } from "@backend/nest/features/led/song-palette";
import { alphaOf, readThemeColors, withAlpha } from "../utils/theme";
import { fetchShowCatalog, showCatalog } from "../utils/show-device";
import { clashes, freeLayer, packLayers } from "../utils/region-clash";
import { gapOnLayer, laneAtY, laneCount, layerForNewRegion } from "../utils/region-lanes";
import { splitRegion } from "../utils/region-split";
import { saveFailed } from "../utils/save-failed";
import { copyParent, linkTarget, promoteChildren } from "@backend/nest/features/led/region-links";
import TimelinePatched from "../utils/timeline-patched";
import { LoadError, WaveformSkeleton } from "./ui/loading";
import { beatSnap, nearestIndex } from "./waveform/beat-snap";
import { focusLoop } from "./waveform/focus-loop";
import { drawCoarse } from "./waveform/coarse-wave";
import { followDeck } from "./waveform/follow-deck";
import { heardTimeOf } from "./waveform/heard-time";
import { setupMinimap } from "./waveform/minimap";
import {
  labelRegion,
  layoutRows,
  paintLinks,
  REGION_SEAM,
  paintHead,
  regionColor,
  styleHandles
} from "./waveform/region-look";
import { viewFollow } from "./waveform/view-follow";

const MIN_PX_PER_SEC = 100;

/** Grid lines closer together than GRID_HIDE_PX are hidden, fully shown from GRID_FULL_PX apart. */
const GRID_HIDE_PX = 10;
const GRID_FULL_PX = 40;

/** How long the "Region deleted" toast (with Undo) stays. */
const UNDO_TOAST_MS = 6000;

/** Max time between the two right-clicks of a "double right-click" (region delete). */
const DOUBLE_RIGHT_CLICK_MS = 400;

/** A region's start in seconds and back in ms can lie a hair before it. */
const TIME_ROUNDING_MS = 0.001;
/** How often the renderer re-anchors the backend transport clock while playing. */
const SYNC_INTERVAL_MS = 250;
/** After undo/redo, its regions are saved once more after this delay (ms), past every edit debounce. */
const HISTORY_RESAVE_MS = 400;
const EDITS_AFTER = "Other edits came after it: go back with Ctrl+Z";

/** Pointer travel (px) before a drag on the waveform becomes a selection box. */
const BOX_SELECT_MIN_PX = 4;
/** Shortest region allowed while snapping is bypassed (Shift held), in seconds. */
const MIN_FREE_LENGTH_S = 0.05;

/** Distance from the view edge (px) where dragging a region starts scrolling the view. */
const EDGE_SCROLL_ZONE_PX = 48;

/** Scroll speed (px per frame) with the pointer at, or past, the view edge. */
const EDGE_SCROLL_MAX_PX = 24;

/** Waveform height (px): regions are drawn over it, one row per layer in use. */
const WAVEFORM_HEIGHT = 200;

/** Minimap height (px): the song overview, showing its detected structure instead of a waveform. */
const MINIMAP_HEIGHT = 44;

/** Regions copied with Ctrl+C (their data), pasted with Ctrl+V; kept across songs while the app runs. */
let regionClipboard: LedRegion[] = [];

interface Props {
  songId: string;
}

/** Where the song closed last was: opened again right after (another page meanwhile), it goes on there. */
let left: {
  songId: string;
  timeS: number;
  pxPerSec: number;
  scroll: number;
  regionId?: string;
} | null = null;

export const WavesurferPlayer: FC<Props> = ({ songId }) => {
  // read when the song is opened, not again while it is: new data builds the player anew
  // (the music stops, the undo steps are gone)
  const song = useQuery(
    trpc.getSong.queryOptions({ ID: songId }, { staleTime: Infinity, refetchOnMount: "always" })
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const { setWs, setRegionsPlugin, setSelectedRegion, destroy } = useWavesurferStore();
  /** What the waveform is waiting for (null = ready): shown over a placeholder. */
  const [loading, setLoading] = useState<{ label: string; percent?: number } | null>(null);
  /** The audio could not be loaded or decoded (file moved, format not supported). */
  const [audioError, setAudioError] = useState<string | null>(null);

  // read when a region is drawn (the waveform's handlers are set up once per song)
  const songColors = useRef<[Rgb, Rgb] | null>(null);
  songColors.current = useSongColors(songId);
  /**
   * A new region's colors: the song's, as its next effect has them; while an arrangement is
   * checked one of its own, told apart from the regions next to it.
   */
  const newColors = (): [Rgb, Rgb, Rgb] => {
    const kept = queryClient.getQueryData(trpc.songSettings.queryKey({ songId }))?.palette;
    const regions = Object.values(useWavesurferStore.getState().ledRegions);
    const pair = isArrangementReview(songId)
      ? null
      : bankPalette(regions, songColors.current, kept);
    if (!pair) return [hsvToRgb(Math.random() * 360, 1, 1), [0, 0, 0], [0, 0, 0]];
    return [pair[0], [0, 0, 0], pair[1]];
  };

  useEffect(() => {
    if (!containerRef.current || !song.data) return;
    const api = trpcClient;
    const logError = (err: unknown) => console.error(err);

    setLoading({ label: "Loading audio…" });
    setAudioError(null);

    api.ledLoadSong.mutate({ songId }).catch(logError);

    // Passed in as external media, so ws.destroy() does not stop it: destroyed explicitly
    // in the cleanup below, or the song keeps playing after a remount / hot reload.
    const audio = new WebAudioPlayer();
    const heardTimeMs = heardTimeOf(audio);
    useWavesurferStore.getState().setHeardTimeMs(heardTimeMs);
    // Colors come from the theme tokens (style.css); applyThemeColors() below re-applies them.
    let theme = readThemeColors();
    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: [theme.waveformTop, theme.waveformBottom],
      progressColor: [theme.waveformProgressTop, theme.waveformProgressBottom],
      cursorColor: theme.playhead,
      cursorWidth: 2,
      // Continuous wave (no bars: thin bars alias into a flickering stripe pattern) at
      // 70 % amplitude, so loud, compressed tracks don't fill the lane edge to edge.
      barHeight: 0.7,
      height: WAVEFORM_HEIGHT,
      minPxPerSec: MIN_PX_PER_SEC,
      media: audio as unknown as HTMLMediaElement,
      url: song.data.url,
      autoCenter: false
    });

    const minimapPlugin = Minimap.create({
      height: MINIMAP_HEIGHT,
      // no waveform: the minimap shows the song's structure (drawn below) and the view window
      waveColor: "transparent",
      progressColor: "transparent",
      overlayColor: theme.minimapOverlay
    });

    const regionsPlugin = Regions.create();

    const { beatGrid, encoderDelayMs } = song.data;
    const beatInterval = 60 / beatGrid.bpm;
    const timeOffset = (beatGrid.startOffsetMs - encoderDelayMs) / 1000;

    const timelinePlugin = TimelinePatched.create({
      timeInterval: beatInterval,
      height: WAVEFORM_HEIGHT,
      timeOffset,
      // Draw the analysed beats so notches match the snap grid on tempo-changing tracks.
      ticks: beatGrid.beats.length
        ? beatGrid.beats.map((b) => ({
            time: (b.offsetMs - encoderDelayMs) / 1000,
            primary: b.beatWithinBar === 1
          }))
        : undefined,
      primaryLabelInterval: beatInterval * 4,
      secondaryLabelInterval: beatInterval,
      primaryColor: theme.gridBar,
      secondaryColor: theme.gridBeat,
      formatTimeCallback: () => "",
      insertPosition: "beforebegin"
    });

    // PLUGINS
    drawCoarse(ws);
    ws.registerPlugin(minimapPlugin);
    ws.registerPlugin(timelinePlugin);
    ws.registerPlugin(regionsPlugin);
    // a link tag wider than its region at the song's end would make the timeline longer than the
    // song: the curve lanes and the playhead, scaled by its width, would no longer line up
    ws.getWrapper()
      .querySelector<HTMLElement>('[part="regions-container"]')
      ?.style.setProperty("overflow-x", "clip");

    setWs(ws);
    setRegionsPlugin(regionsPlugin);
    useWavesurferStore
      .getState()
      .setBpm(
        song.data.beatGrid.bpm || null,
        tempoOf({ ...song.data.beatGrid, encoderDelayMs: song.data.encoderDelayMs })
      );
    useWavesurferStore.getState().setBeatTimesMs(
      song.data.beatGrid.beats.map((b) => b.offsetMs - song.data.encoderDelayMs),
      song.data.beatGrid.beats
        .filter((b) => b.beatWithinBar === 1)
        .map((b) => b.offsetMs - song.data.encoderDelayMs)
    );

    // Two grid layers faded by their on-screen spacing: zooming in shows the bar lines
    // (every 4th beat), then the beat lines.
    const gridOpacity = (spacingPx: number) =>
      Math.max(0, Math.min(1, (spacingPx - GRID_HIDE_PX) / (GRID_FULL_PX - GRID_HIDE_PX)));
    let lastMinPxPerSec = MIN_PX_PER_SEC;
    const setTimelineOpacity = (minPxPerSec: number) => {
      lastMinPxPerSec = minPxPerSec;
      // Use the scale actually drawn: fully zoomed out the waveform is stretched to fit the
      // view, so a smaller requested minPxPerSec must not fade the grid without a visible zoom.
      const duration = ws.getDuration();
      const fitPxPerSec = duration > 0 ? ws.getWidth() / duration : 0;
      const beatPx = Math.max(minPxPerSec, fitPxPerSec) * beatInterval;
      // Theme tokens give each layer its full strength; zoom scales it down.
      const barAlpha = gridOpacity(beatPx * 4) * alphaOf(theme.gridBar);
      const beatAlpha = gridOpacity(beatPx) * alphaOf(theme.gridBeat);
      timelinePlugin.setOptions({
        primaryColor: withAlpha(theme.gridBar, Number(barAlpha.toFixed(3))),
        secondaryColor: withAlpha(theme.gridBeat, Number(beatAlpha.toFixed(3)))
      });
    };

    setTimelineOpacity(MIN_PX_PER_SEC);
    ws.on("zoom", setTimelineOpacity);

    const {
      setFollow,
      holdAutoScroll,
      dispose: stopViewFollow
    } = viewFollow(ws, containerRef.current);
    curveDrag.hold = holdAutoScroll;
    const minimap = setupMinimap(ws, minimapPlugin, theme, { setFollow, holdAutoScroll });

    // --- backend transport: the audio heard here is the master clock ---
    let lastSyncMs = 0;
    ws.on("play", () => {
      // DJ mode: the sound comes from rekordbox, this player only shows deck 1
      if (useDjStore.getState().enabled) return ws.pause();
      api.ledPlay.mutate({ fromMs: heardTimeMs() }).catch(logError);
    });
    /**
     * While paused with live preview on, show the still frame of `timeMs`: every
     * region on air then, every layer (strips + Stage view alike); outside every
     * region, stop the preview.
     */
    const previewAt = (atMs: number) => {
      const timeMs = atMs + TIME_ROUNDING_MS;
      const { livePreview, ledRegions, setPreviewClock } = useWavesurferStore.getState();
      if (!livePreview) return;
      const hit = Object.values(ledRegions).find(
        (r) => !r.hidden && timeMs >= r.startMs && timeMs < r.endMs
      );
      if (!hit) {
        setPreviewClock(null);
        api.wledEndPreview.mutate().catch(logError);
        return;
      }
      setPreviewClock({ regionId: hit.id, atMs: timeMs });
      api.ledPreviewAt.mutate({ timeMs }).catch(logError);
    };

    ws.on("pause", () => {
      // The backend switches off what playback turned on; with live preview on,
      // the region at the pause point shows its frame of that moment.
      api.ledPause.mutate().catch(logError);
      previewAt(ws.getCurrentTime() * 1000);
    });
    /** The song goes back to where it was left: the strips wait for a click or play (the DJ's wish). */
    let reopening = false;
    ws.on("seeking", (timeS) => {
      // DJ mode moves the cursor every frame to follow rekordbox: nothing to send
      if (useDjStore.getState().enabled) return;
      api.ledSeek.mutate({ timeMs: timeS * 1000 }).catch(logError);
      if (!ws.isPlaying() && !reopening) previewAt(timeS * 1000);
    });
    const syncClock = () => {
      const now = performance.now();
      if (!ws.isPlaying() || now - lastSyncMs < SYNC_INTERVAL_MS) return;
      lastSyncMs = now;
      api.ledSync.mutate({ timeMs: heardTimeMs() }).catch(logError);
    };
    ws.on("timeupdate", syncClock);
    // timeupdate comes with the page's frames: one a second while the window is minimised
    const syncTimer = setInterval(syncClock, SYNC_INTERVAL_MS);

    // --- region persistence ---
    /** Regions to save (null: to delete), by id. */
    const unsaved = new Map<string, LedRegion | null>();
    /** A show made outside is on its way here: what is edited until then is of the old one. */
    let replacing = false;
    /** How many such shows replaced the open one. */
    let replacements = 0;
    const flush = () => {
      if (replacing || !unsaved.size) return;
      const regions = [...unsaved.values()].filter((r) => r !== null);
      const deleteIds = [...unsaved.keys()].filter((id) => !unsaved.get(id));
      unsaved.clear();
      api.ledSaveRegions.mutate({ regions, deleteIds }).catch(saveFailed);
    };
    /** What one edit changes is saved as one: half of a split alone would overlap the whole. */
    const saveSoon = (id: string, data: LedRegion | null) => {
      if (!unsaved.size) queueMicrotask(flush);
      unsaved.set(id, data);
    };
    const save = (region: LedRegion) => saveSoon(region.id, region);
    const remove = (id: string) => saveSoon(id, null);
    /**
     * Save a region's current times (and its effect, or a default one when new). A
     * region now over another one on its layer goes to a free layer (blended on the
     * strip); false, and nothing saved, when every layer is taken there. A new
     * region starts on `newLayer` (the lane it was made in) when that is free.
     */
    const persistRegion = (region: Region, newLayer = 0): boolean => {
      const store = useWavesurferStore.getState();
      const existing: LedRegion | undefined = store.ledRegions[region.id];
      const data: LedRegion = {
        ...(existing ?? {
          label: `Region ${Object.keys(store.ledRegions).length + 1}`,
          layer: newLayer || undefined,
          effect: { ...DEFAULT_WLED_EFFECT, col: newColors() }
        }),
        id: region.id,
        songId,
        startMs: region.start * 1000,
        endMs: region.end * 1000
      };
      if (existing?.automation) {
        data.automation = fitAutomation(existing.automation, existing, data);
      }
      data.effect = fitPeriod(data.effect, data.endMs - data.startMs, bpmOver(store, data));
      data.effect = alignToBars(data.effect, data.startMs, store.beatTimesMs, store.barTimesMs[0]);
      const layer = freeLayer(store.ledRegions, data);
      if (layer === null) {
        toast.error(`Every layer is taken there (${MAX_REGION_LAYER + 1} regions at once at most)`);
        return false;
      }
      data.layer = layer || undefined;
      store.setLedRegion(data);
      save(data);
      return true;
    };

    const { beatTimes, buildFallbackGrid, gridTimes, snapTime, isZoomedOut, subdivisions } =
      beatSnap(ws, beatGrid.beats, encoderDelayMs, beatInterval, timeOffset);

    // --- region positions ---
    /** Position of each region before the current gesture, to detect real changes. */
    const settled = new WeakMap<Region, { start: number; end: number }>();
    const settle = (region: Region) =>
      settled.set(region, { start: region.start, end: region.end });

    /** Saves regions as they are in the store. */
    const saveNow = (regions: Region[]) => {
      const { ledRegions } = useWavesurferStore.getState();
      for (const { id } of regions) if (ledRegions[id]) save(ledRegions[id]);
    };

    /** A move no layer has room for: every region of it back where, and on the layer, it was. */
    const putBack = (
      moved: { region: Region; before?: { start: number; end: number }; data?: LedRegion }[]
    ) => {
      for (const { region, before, data } of moved) {
        if (before) region.setOptions(before);
        if (data) useWavesurferStore.getState().setLedRegion(data);
        settle(region);
      }
      saveNow(moved.map((m) => m.region));
    };

    /** Ids of the regions grouped with `id` (itself included); just it when ungrouped. */
    const groupOf = (id: string): string[] => {
      const { ledRegions } = useWavesurferStore.getState();
      const groupId = ledRegions[id]?.groupId;
      if (!groupId) return [id];
      return Object.values(ledRegions)
        .filter((r) => r.groupId === groupId)
        .map((r) => r.id);
    };

    const selectRegion = (region: Region) => {
      if (useWavesurferStore.getState().selectedRegion?.id === region.id) return;
      setSelectedRegion(region);
    };

    // The region the playhead enters becomes the selected one (playback, seeking,
    // DJ mode). Only on entering: a region picked by hand stays selected while the
    // playhead is in it, even as regions of other lanes start over it, then until the
    // playhead reaches the next one. Overlapping regions: the one that started last.
    let regionUnderCursor: string | null = null;
    /** The region last clicked (picked by hand), until the playhead selects another one. */
    let handPicked: string | null = null;
    ws.on("timeupdate", (timeS) => {
      // a name or number being typed belongs to the region it was started in
      if (isTextField(document.activeElement) || isPicking(document.activeElement)) return;
      if (curveDrag.active) return; // its lanes must stay under the pointer
      const t = timeS * 1000 + TIME_ROUNDING_MS;
      let hit: LedRegion | null = null;
      for (const r of Object.values(useWavesurferStore.getState().ledRegions)) {
        if (t >= r.startMs && t < r.endMs && (!hit || r.startMs > hit.startMs)) hit = r;
      }
      const id = hit?.id ?? null;
      if (id === regionUnderCursor) return;
      regionUnderCursor = id;
      const { selectedIds, selectedRegion, ledRegions } = useWavesurferStore.getState();
      // a selection of several regions (Ctrl / Shift + click) stays
      if (selectedIds.length > 1) return;
      const picked = selectedRegion ? ledRegions[selectedRegion.id] : undefined;
      if (picked?.id === handPicked && picked && t >= picked.startMs && t < picked.endMs) return;
      handPicked = null;
      const region = id ? regionsPlugin.getRegions().find((r) => r.id === id) : undefined;
      if (region) selectRegion(region);
    });

    const highlightRegion = (region: Region | null, selected: boolean) => {
      if (!region?.element) return;
      region.setOptions({ color: regionColor(region.id, selected) });
      paintHead(region, selected);
      region.element.style.boxShadow = selected
        ? `inset 0 0 0 2px ${theme.regionRing}`
        : REGION_SEAM;
      region.element.dataset.selected = selected ? "1" : "";
    };

    /** The link group being pointed at (null: the selected region's is outlined). */
    let shownGroup: string | null = null;
    /** The region group (groupId) under the pointer (null: the selected region's is framed). */
    let hoverGroup: string | null = null;
    // one dashed frame around a region group's members, in the wrapper so it scrolls with them
    const groupFrame = document.createElement("div");
    Object.assign(groupFrame.style, {
      position: "absolute",
      display: "none",
      pointerEvents: "none",
      zIndex: "4",
      borderRadius: "3px",
      border: "2px dashed"
    });
    groupFrame.dataset.groupFrame = "1";
    ws.getWrapper().appendChild(groupFrame);
    const paintGroupFrame = () => {
      const { ledRegions, selectedRegion } = useWavesurferStore.getState();
      const groupId =
        hoverGroup ?? (selectedRegion ? ledRegions[selectedRegion.id]?.groupId : undefined);
      const members = groupId
        ? regionsPlugin.getRegions().filter((r) => ledRegions[r.id]?.groupId === groupId)
        : [];
      const rects = members.flatMap((r) => (r.element ? [r.element.getBoundingClientRect()] : []));
      if (rects.length < 2) {
        groupFrame.style.display = "none";
        return;
      }
      const wrap = ws.getWrapper().getBoundingClientRect();
      const pad = 3;
      const left = Math.min(...rects.map((b) => b.left)) - wrap.left - pad;
      const top = Math.min(...rects.map((b) => b.top)) - wrap.top - pad;
      const right = Math.max(...rects.map((b) => b.right)) - wrap.left + pad;
      Object.assign(groupFrame.style, {
        display: "block",
        borderColor: theme.regionRing,
        left: `${left}px`,
        top: `${Math.max(0, top)}px`,
        // not past the song's end: that would make the timeline longer
        width: `${Math.min(wrap.width, right) - left}px`,
        height: `${Math.min(wrap.height, Math.max(...rects.map((b) => b.bottom)) - wrap.top + pad) - Math.max(0, top)}px`
      });
    };
    // after a zoom or a window resize (fully zoomed out: regions refit to the new width)
    // the regions are laid out again in the next frame
    ws.on("zoom", () => requestAnimationFrame(paintGroupFrame));
    ws.on("resize", () => requestAnimationFrame(paintGroupFrame));
    const refreshLinks = () => {
      paintLinks(regionsPlugin.getRegions(), shownGroup);
      paintGroupFrame();
    };

    /** Outlines the link group of the region under the pointer (null: the selected one's). */
    const showGroupOf = (regionId: string | null) => {
      const data = regionId ? useWavesurferStore.getState().ledRegions[regionId] : undefined;
      const hovered = data?.groupId ?? null;
      if (hovered !== hoverGroup) {
        hoverGroup = hovered;
        paintGroupFrame();
      }
      const next = data ? (data.parentId ?? data.id) : null;
      if (next === shownGroup) return;
      shownGroup = next;
      refreshLinks();
    };

    /** Re-read the theme tokens and recolor waveform, minimap, grid and selection. */
    const applyThemeColors = () => {
      theme = readThemeColors();
      minimap.applyTheme(theme);
      ws.setOptions({
        waveColor: [theme.waveformTop, theme.waveformBottom],
        progressColor: [theme.waveformProgressTop, theme.waveformProgressBottom],
        cursorColor: theme.playhead
      });
      setTimelineOpacity(lastMinPxPerSec);
      highlightRegion(useWavesurferStore.getState().selectedRegion, true);
    };
    const unsubscribeTheme = useThemeStore.subscribe((state, prev) => {
      if (state.resolved !== prev.resolved) applyThemeColors();
    });

    const layoutRegionRows = () => layoutRows(regionsPlugin.getRegions());

    // Keep region names and effects on the waveform in sync with edits (inspector, new regions).
    const unsubscribeLabels = useWavesurferStore.subscribe((state, prev) => {
      if (state.ledRegions === prev.ledRegions) return;
      layoutRegionRows();
      for (const region of regionsPlugin.getRegions()) {
        const now = state.ledRegions[region.id];
        const before = prev.ledRegions[region.id];
        if (
          now?.label !== before?.label ||
          now?.effect.fx !== before?.effect.fx ||
          now?.effect.fxName !== before?.effect.fxName ||
          now?.hidden !== before?.hidden ||
          // the hover text gives the length and times
          now?.startMs !== before?.startMs ||
          now?.endMs !== before?.endMs
        )
          labelRegion(region, now);
      }
      refreshLinks();
    });

    const unsubscribeSelection = useWavesurferStore.subscribe((state, prev) => {
      const selection = state.selectedIds !== prev.selectedIds;
      if (!selection && state.ledRegions === prev.ledRegions) return;
      // tints follow the lights' color (and the selection): recolor when either changes
      for (const region of regionsPlugin.getRegions()) {
        const selected = state.selectedIds.includes(region.id);
        if (region.color !== regionColor(region.id, selected)) highlightRegion(region, selected);
      }
      // the selected region's link group stays outlined
      if (selection) refreshLinks();
    });

    /**
     * After originals were deleted: each one's earliest remaining linked copy
     * takes over as the original, the other copies link to it (saved; the backend
     * does the same if it gets the delete first).
     */
    const promoteOrphans = (deletedIds: string[]): boolean => {
      const store = useWavesurferStore.getState();
      const updates = deletedIds.flatMap((id) =>
        promoteChildren(Object.values(useWavesurferStore.getState().ledRegions), id)
      );
      if (!updates.length) return false;
      store.setLedRegions({
        ...store.ledRegions,
        ...Object.fromEntries(updates.map((r) => [r.id, r]))
      });
      for (const r of updates) save(r);
      return true;
    };

    /**
     * Regions that no longer overlap anything on their upper layer move down
     * (packLayers()): an upper lane only holds regions overlapping another one.
     * Saved; part of the edit's undo step. Returns the moved regions as they were.
     */
    const repack = (): LedRegion[] => {
      const store = useWavesurferStore.getState();
      const moved = packLayers(store.ledRegions);
      if (!moved.length) return [];
      const before = moved.map((r) => store.ledRegions[r.id]);
      store.setLedRegions({
        ...store.ledRegions,
        ...Object.fromEntries(moved.map((r) => [r.id, r]))
      });
      for (const r of moved) save(r);
      return before;
    };

    /** A toast's Undo of the change just made (call it after the change). */
    const undoAction = () => {
      const undoIt = undoOfLast();
      return () => {
        if (!disposed && !undoIt()) toast(EDITS_AFTER);
      };
    };

    const deleteRegion = (region: Region) => {
      const store = useWavesurferStore.getState();
      const data: LedRegion | undefined = store.ledRegions[region.id];
      const { id, start, end } = region;
      if (store.selectedRegion?.id === region.id) setSelectedRegion(null);
      region.remove();
      store.removeLedRegion(region.id);
      // the copies of a deleted original: one step with the delete, Undo brings all back
      const promoted = promoteOrphans([id]);
      const lowered = repack();
      if (promoted) {
        remove(id);
        toast("Original deleted: its longest linked copy is the original now", {
          duration: UNDO_TOAST_MS,
          action: { label: "Undo", onClick: undoAction() }
        });
        return;
      }
      remove(region.id);

      const before = replacements;
      toast("Region deleted", {
        duration: UNDO_TOAST_MS,
        action: {
          label: "Undo",
          onClick: () => {
            if (disposed) return; // another song is loaded by now
            // its show was replaced: the region would be mixed into the new one
            if (replacements !== before) return void toast(EDITS_AFTER);
            if (useWavesurferStore.getState().ledRegions[id]) return; // back already (Ctrl+Z)
            // regions that moved down when it went go back up (unless edited since), so
            // the restored region is under them again, not blended over them
            for (const was of lowered) {
              const now = useWavesurferStore.getState().ledRegions[was.id];
              if (!now || now.layer === was.layer) continue;
              const back = { ...now, layer: was.layer };
              if (clashes(useWavesurferStore.getState().ledRegions, back)) continue;
              useWavesurferStore.getState().setLedRegion(back);
              save(back);
            }
            const layer = data ? freeLayer(useWavesurferStore.getState().ledRegions, data) : 0;
            if (layer === null) {
              toast.error("Can't restore: every layer is taken there now");
              return;
            }
            // Same id, times and effect, so it is the same region again.
            const restored = addRegion(id, start, end);
            if (data) {
              const back = {
                ...data,
                layer: layer || undefined,
                // its original may be gone, or a copy itself, by now
                parentId:
                  data.parentId && copyParent(data, useWavesurferStore.getState().ledRegions)
              };
              useWavesurferStore.getState().setLedRegion(back);
              save(back);
            } else persistRegion(restored);
            selectRegion(restored);
          }
        }
      });
    };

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
          toast.error(
            `Every layer is taken there (${MAX_REGION_LAYER + 1} regions at once at most)`
          );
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
      const cut = selectedData().filter(
        (r) => atMs - r.startMs >= least && r.endMs - atMs >= least
      );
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

    /** Deletes several regions at once; one undo step (and the toast's Undo) brings them back. */
    const deleteRegions = (ids: string[]) => {
      const store = useWavesurferStore.getState();
      setSelectedRegion(null);
      for (const region of regionsPlugin.getRegions()) {
        if (!ids.includes(region.id)) continue;
        region.remove();
        store.removeLedRegion(region.id);
        remove(region.id);
      }
      promoteOrphans(ids);
      repack();
      toast(`${ids.length} regions deleted`, {
        duration: UNDO_TOAST_MS,
        action: { label: "Undo", onClick: undoAction() }
      });
    };

    /** Move a region by whole beats (or bars) along the analysed grid, keeping its length. */
    /**
     * Moves `region` a beat (bar) along the grid, the other selected regions by the
     * same time; the selection stays inside the song as a whole. Every one back
     * where it was when one of them finds no free layer.
     */
    const nudgeRegion = (region: Region, steps: number, bars: boolean) => {
      const times = gridTimes(bars);
      if (!times.length) return;
      const { selectedIds } = useWavesurferStore.getState();
      const moved = regionsPlugin
        .getRegions()
        .filter((r) => r === region || selectedIds.includes(r.id));
      const index = Math.max(
        0,
        Math.min(times.length - 1, nearestIndex(times, region.start) + steps)
      );
      const lo = -Math.min(...moved.map((r) => r.start));
      const hi = ws.getDuration() - Math.max(...moved.map((r) => r.end));
      const delta = Math.max(lo, Math.min(hi, times[index] - region.start));
      // at the song's edges the nearest line may lie the other way
      if (delta * steps <= 0) return;
      // from the front of the move: none meets a selected one that is still to be moved
      moved.sort((a, b) => (b.start - a.start) * Math.sign(delta));
      const { ledRegions } = useWavesurferStore.getState();
      const before = moved.map((r) => ({
        region: r,
        before: { start: r.start, end: r.end },
        data: ledRegions[r.id]
      }));
      for (const r of moved) r.setOptions({ start: r.start + delta, end: r.end + delta });
      if (!moved.every((r) => persistRegion(r))) putBack(before);
      else repack();
      for (const r of moved) settle(r);
    };

    const { toggleLoop, stopLoop, dispose: stopFocusLoop } = focusLoop(ws);
    // development control (src/backend/dev-control.ts): Claude loops a region (as the L key)
    // or goes to an exact moment, playing on or held still for a look or a photo
    const stopDevControl = window.electron.onDevCommand?.((command) => {
      const state = useWavesurferStore.getState();
      const dark = state.livePreview ? "" : " (show lights are off: the strip stays dark)";
      if (command.name === "loop") {
        if (!command.regionId) {
          stopLoop();
          return "loop off";
        }
        const region = regionsPlugin.getRegions().find((r) => r.id === command.regionId);
        if (!region) return `region ${command.regionId} is not in the open song`;
        if (state.loopRegionId !== command.regionId) toggleLoop(region);
        const label = state.ledRegions[command.regionId]?.label ?? "";
        return `looping "${label}" ${formatSongTime(region.start * 1000)}-${formatSongTime(region.end * 1000)}${dark}`;
      }
      if (command.name !== "seek") return `${command.name}: done by the app, not the window`;
      if (useDjStore.getState().enabled)
        return "DJ mode is on: rekordbox moves the playhead, not this player";
      const timeS = Math.min(command.ms / 1000, ws.getDuration());
      if (!command.play && ws.isPlaying()) ws.pause();
      // already there: setTime fires no seek event, so send the held frame here
      const unmoved = Math.abs(ws.getCurrentTime() - timeS) < 0.001;
      ws.setTime(timeS);
      if (unmoved && !command.play && !ws.isPlaying()) previewAt(timeS * 1000);
      if (command.play && !ws.isPlaying()) ws.play().catch(logError);
      const onAir = Object.values(state.ledRegions)
        .filter((r) => !r.hidden && command.ms >= r.startMs && command.ms < r.endMs)
        .sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0));
      const regions =
        onAir.map((r) => `layer ${(r.layer ?? 0) + 1} "${r.label}"`).join(", ") || "no region";
      return `${command.play ? "playing from" : "holding"} ${formatSongTime(timeS * 1000)} · on air: ${regions}${dark}`;
    });

    /** Selects the next (1) or previous (-1) region by start; with none selected, from the playhead. */
    const selectNeighbour = (step: 1 | -1) => {
      const { selectedRegion, setSelection } = useWavesurferStore.getState();
      const { ledRegions } = useWavesurferStore.getState();
      const layer = (r: Region) => ledRegions[r.id]?.layer ?? 0;
      const all = regionsPlugin
        .getRegions()
        .sort((a, b) => a.start - b.start || layer(a) - layer(b));
      const now = ws.getCurrentTime();
      const region = selectedRegion
        ? all[all.findIndex((r) => r.id === selectedRegion.id) + step]
        : step > 0
          ? all.find((r) => r.start >= now)
          : all.findLast((r) => r.start < now);
      if (!region) return;
      handPicked = region.id;
      setSelection(region, [region.id]);
      // scrolled into view when its start is outside it
      const x = (region.start / (ws.getDuration() || 1)) * ws.getWrapper().clientWidth;
      const from = ws.getScroll();
      if (x >= from && x < from + ws.getWidth()) return;
      setFollow(false);
      ws.setScroll(Math.max(0, x - ws.getWidth() / 4));
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // prevented: the bar between timeline and stage took the arrow key
      if (e.defaultPrevented || isTypingTarget(e.target)) return;
      if (gesture && e.code === "Escape") {
        e.preventDefault();
        cancelGesture();
        return;
      }
      // a region is in the hand: only its release puts it on a free lane, an edit before that saves it over another
      if (gesture && e.code !== "Space") return;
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
          regionClipboard = chosen;
          toast(
            chosen.length > 1 ? `Copied ${chosen.length} regions` : `Copied "${chosen[0].label}"`
          );
          return;
        }
        if (key === "v" && regionClipboard.length) {
          e.preventDefault();
          placeCopies(regionClipboard, snapTime(ws.getCurrentTime(), false) * 1000);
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
            await api.ledAddOffMark.mutate({ songId, ms });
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
            mark(songId, ws.isPlaying() ? heardTimeMs() : ws.getCurrentTime() * 1000).catch(
              logError
            );
          break;
        }
        case "ArrowLeft":
        case "ArrowRight":
          // not after a click on the stage, like Delete
          if (lastPointerArea() === "stage") return;
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            selectNeighbour(e.code === "ArrowLeft" ? -1 : 1);
            return;
          }
          if (!selected) return;
          e.preventDefault();
          nudgeRegion(selected, e.code === "ArrowLeft" ? -1 : 1, e.shiftKey);
          break;
      }
    };

    // --- live snapping while dragging / resizing ---
    // The plugin moves a region by adding each pointer delta to its *current* position, and it
    // drops moves that would cross the edges. Snapping that position would swallow small deltas,
    // and dropped moves would leave the region offset from the cursor. Instead the unsnapped
    // position is derived from the pointer itself (time under the cursor minus the grab offset),
    // and the plugin's update is only used as the trigger to apply the snapped result.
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
    (regionsPlugin as unknown as { adjustScroll: (region: Region) => void }).adjustScroll =
      () => {};

    /** Song time under a viewport x coordinate; the wrapper spans the whole (scrolled) song. */
    const timeAtX = (clientX: number) => {
      const rect = ws.getWrapper().getBoundingClientRect();
      return rect.width ? ((clientX - rect.left) / rect.width) * ws.getDuration() : 0;
    };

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
        next.effect = alignToBars(
          next.effect,
          next.startMs,
          store.beatTimesMs,
          store.barTimesMs[0]
        );
        store.setLedRegion(next);
      }
    };

    /** While dragging near the view's edges, scroll towards the pointer (faster the closer). */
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
          (Math.min(Math.abs(depth), EDGE_SCROLL_ZONE_PX) / EDGE_SCROLL_ZONE_PX) *
            EDGE_SCROLL_MAX_PX
        );
      const scroll = ws.getScroll();
      ws.setScroll(scroll + step);
      if (ws.getScroll() === scroll) return false;
      setFollow(false);
      return true;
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
      handPicked = next.region.id;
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

    // A click on a region selects it and seeks to the clicked spot (the waveform's own
    // click handler); Alt + click selects it and puts the playhead at its start.
    // The Alt release after such a click must not toggle the hidden menu bar.
    let swallowAltUp = false;
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key !== "Alt" || !swallowAltUp) return;
      swallowAltUp = false;
      e.preventDefault();
    };
    regionsPlugin.on("region-clicked", (region, e) => {
      handPicked = region.id;
      if (groupMoved) return; // the release of a moved selection: it stays selected
      const store = useWavesurferStore.getState();
      // Ctrl + click: add the region to the selection, or take it out
      if (e.ctrlKey || e.metaKey) {
        e.stopPropagation();
        const has = store.selectedIds.includes(region.id);
        const ids = has
          ? store.selectedIds.filter((id) => id !== region.id)
          : [...store.selectedIds, region.id];
        const primary = has
          ? (regionsPlugin.getRegions().find((r) => r.id === ids[ids.length - 1]) ?? null)
          : region;
        store.setSelection(primary, ids);
        return;
      }
      // Shift + click: every region from the selected one to this one
      if (e.shiftKey && store.selectedRegion && store.selectedRegion.id !== region.id) {
        e.stopPropagation();
        const from = Math.min(store.selectedRegion.start, region.start);
        const to = Math.max(store.selectedRegion.start, region.start);
        const ids = regionsPlugin
          .getRegions()
          .filter((r) => r.start >= from && r.start <= to)
          .map((r) => r.id);
        store.setSelection(region, ids);
        return;
      }
      if (e.altKey) {
        e.stopPropagation();
        swallowAltUp = true;
        if (store.selectedIds.length > 1) store.setSelection(region, [region.id]);
        else selectRegion(region);
        ws.setTime(region.start);
        return;
      }
      // a grouped region: its whole group (Alt + click above picks just the one)
      const group = groupOf(region.id);
      if (group.length > 1) {
        store.setSelection(region, group);
        return;
      }
      if (store.selectedRegion?.id === region.id && store.selectedIds.length <= 1) return;
      // a plain click on one of several selected: just that one (selectRegion keeps the
      // selection when the region is already its primary)
      if (store.selectedIds.length > 1) store.setSelection(region, [region.id]);
      else selectRegion(region);
    });

    // --- box selection: drag on the waveform outside the regions, like a desktop ---
    // The regions the box touches get selected (Ctrl: added to the selection). The
    // waveform lives in a shadow root, so the target is found on the composed path.
    // The box's start is kept as song time, so it stays on the song while the view scrolls.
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

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("pointermove", handlePointerMove, true);
    window.addEventListener("pointerup", endGesture, true);
    window.addEventListener("pointercancel", endGesture, true);
    window.addEventListener("blur", handleBlur);

    let disposed = false;

    /**
     * Take the effect numbers as saved now and label the regions again: loading a device's
     * catalog moves regions to their effect's number in it (effect-names.ts).
     */
    const takeSavedRegions = (): Promise<void> => {
      const asked = useWavesurferStore.getState().ledRegions;
      return api.ledListRegions
        .query({ songId })
        .then((fresh) => {
          if (disposed) return;
          // an edit that isn't in `fresh` yet must not be reverted: read again after it
          if (isEditing() || useWavesurferStore.getState().ledRegions !== asked) {
            setTimeout(() => !disposed && takeSavedRegions(), HISTORY_RESAVE_MS);
            return;
          }
          let renumbered = false;
          unrecorded(() => {
            for (const data of fresh) {
              const now = useWavesurferStore.getState().ledRegions[data.id];
              if (!now) continue; // a show made in the background: onShowGenerated draws it
              // only the effect's number and name: an edit whose save failed must not be half taken back
              const { fx, fxName } = data.effect;
              if (now.effect.fxName && now.effect.fxName !== fxName) continue;
              if (now.effect.fx !== fx) renumbered = true;
              // unchanged ones stay the same object: a toast's Undo still knows its change
              if (now.effect.fx !== fx || now.effect.fxName !== fxName)
                useWavesurferStore
                  .getState()
                  .setLedRegion({ ...now, effect: { ...now.effect, fx, fxName } });
            }
          });
          // the undo steps hold the numbers of the old effect list
          if (renumbered) resetHistory();
          const { ledRegions } = useWavesurferStore.getState();
          for (const region of regionsPlugin.getRegions())
            labelRegion(region, ledRegions[region.id]);
        })
        .catch(logError);
    };
    // a strip came back with another effect list (new firmware): its regions may have moved
    const stopCatalogWatch = window.electron.onWledCatalog?.(() => takeSavedRegions());
    // the open song's show was written by another process (tools/show-gen, in the background
    // or in a terminal): taken whole as one undo step, else the next edit would mix two shows
    let regionsLoaded = false;
    /** The view's scroll (px): when the song closes, its elements are gone already. */
    let scrolledTo = 0;
    ws.on("scroll", (_from, _to, scrollLeft) => (scrolledTo = scrollLeft));
    let announced = 0;
    const takeShow = async (nth: number): Promise<void> => {
      if (disposed || nth !== announced) return;
      const { ledRegions } = useWavesurferStore.getState();
      const show = regionsLoaded ? await api.ledListRegions.query({ songId }) : null;
      if (disposed || nth !== announced) return;
      const had = Object.keys(ledRegions).length;
      // edited or undone meanwhile: `show` may be from before that, and is read again
      const current = useWavesurferStore.getState().ledRegions === ledRegions;
      if (current && show?.length === had && show.every((r) => ledRegions[r.id])) {
        replacing = false; // loaded with it
        return flush();
      }
      // a region in the hand is put down first: undo brings it back as it was left
      if (!show || !current || isHeld()) {
        setTimeout(() => takeShow(nth).catch(takeFailed), HISTORY_RESAVE_MS);
        return;
      }
      replacing = false;
      replacements++;
      unsaved.clear(); // edits of the old show: undo brings them back with it
      replaceRegions(Object.fromEntries(show.map((r) => [r.id, r])), true);
      toast(
        !show.length
          ? "This song's show was removed outside the editor"
          : had
            ? "This song got a new show"
            : "This song got a generated show",
        { action: { label: "Undo", onClick: undoAction() } }
      );
    };
    const takeFailed = (error: unknown) => {
      logError(error);
      replacing = false;
      flush();
    };
    const stopShowWatch = window.electron.onShowGenerated?.((id) => {
      if (id !== songId) return;
      const nth = ++announced;
      void queryClient.invalidateQueries(trpc.songSettings.queryFilter({ songId }));
      void queryClient.invalidateQueries(trpc.generatedShow.queryFilter({ songId }));
      replacing = true;
      takeShow(nth).catch(takeFailed);
    });

    const addRegion = (id: string, start: number, end: number) => {
      const region = regionsPlugin.addRegion({
        id,
        start,
        end,
        color: regionColor(id),
        drag: true,
        resize: true
      });
      styleHandles(region);
      if (region.element) region.element.style.boxShadow = REGION_SEAM;
      paintHead(region, false);
      settle(region);
      labelRegion(region, useWavesurferStore.getState().ledRegions[id]);
      // the link group under the pointer gets outlined
      region.element?.addEventListener("mouseenter", () => showGroupOf(region.id));
      region.element?.addEventListener("mouseleave", () => showGroupOf(null));
      refreshLinks();
      layoutRegionRows();
      // Double right-click deletes the region (the browser context menu is suppressed on regions).
      let lastRightClick = 0;
      region.element?.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const now = performance.now();
        if (now - lastRightClick < DOUBLE_RIGHT_CLICK_MS) deleteRegion(region);
        lastRightClick = now;
      });
      return region;
    };

    // loading steps: fetching the file (with progress), decoding, drawing
    ws.on("loading", (percent) => setLoading({ label: "Loading audio…", percent }));
    ws.on("decode", () => setLoading({ label: "Drawing waveform…" }));
    ws.once("ready", () => setLoading(null));
    ws.on("error", (err) => {
      logError(err);
      // not a loading state: the placeholder would keep animating forever
      setLoading(null);
      setAudioError(err instanceof Error && err.message ? err.message : "unknown error");
    });

    ws.once("ready", (duration) => {
      buildFallbackGrid(duration);
      api.ledListRegions
        .query({ songId })
        .then((stored) => {
          if (disposed) return;
          for (const data of stored) {
            useWavesurferStore.getState().setLedRegion(data);
            addRegion(data.id, data.startMs / 1000, data.endMs / 1000);
          }
          // effect names need the show device's catalog: label again once it is loaded
          fetchShowCatalog().then(takeSavedRegions).catch(logError);
          // undo history starts with the song as loaded
          // regions saved on an upper lane without overlapping anything move down
          repack();
          resetHistory();
          regionsLoaded = true;
          // not over a seek or playback started meanwhile; in DJ mode deck 1 sets the time
          if (left?.songId !== songId || ws.getCurrentTime() || useDjStore.getState().enabled)
            return;
          ws.zoom(left.pxPerSec);
          reopening = true;
          ws.setTime(left.timeS);
          reopening = false;
          ws.setScroll(left.scroll);
          const { regionId } = left;
          setSelectedRegion(regionsPlugin.getRegions().find((r) => r.id === regionId) ?? null);
        })
        .catch(logError);
    });

    const stopFollowDeck = followDeck(ws, songId, encoderDelayMs);

    // Undo / redo of regions: save the step and bring the waveform's regions in line.
    setHistoryApplier((from, to, stored) => {
      // originals first: the backend plays no copy whose original it doesn't have yet; of those
      // the new ones first: a split done again shortens its first half once the second is there
      const changed = Object.values(stored ? {} : to)
        .filter((r) => from[r.id] !== r)
        .sort(
          (a, b) =>
            Number(!!a.parentId) - Number(!!b.parentId) ||
            Number(a.id in from) - Number(b.id in from)
        );
      for (const r of changed) save(r);
      // An edit's debounced save (editor, curve lanes) may still be pending and would
      // overwrite the undone state: save it again once those have fired.
      setTimeout(() => {
        const now = useWavesurferStore.getState().ledRegions;
        for (const r of changed) if (now[r.id] === r) save(r);
      }, HISTORY_RESAVE_MS);
      for (const id of Object.keys(from)) {
        if (!to[id]) remove(id);
      }
      const shown = new Map(regionsPlugin.getRegions().map((r) => [r.id, r]));
      for (const [id, region] of shown) {
        if (to[id]) continue;
        if (useWavesurferStore.getState().selectedRegion?.id === id) setSelectedRegion(null);
        region.remove();
      }
      for (const r of Object.values(to)) {
        const start = r.startMs / 1000;
        const end = r.endMs / 1000;
        const region = shown.get(r.id);
        if (!region) addRegion(r.id, start, end);
        else if (region.start !== start || region.end !== end) {
          region.setOptions({ start, end });
          settle(region);
        }
      }
      paintGroupFrame();
      // paused: the strips and the stage show the undone state
      if (!ws.isPlaying() && !useDjStore.getState().enabled) previewAt(ws.getCurrentTime() * 1000);
    });

    /**
     * Double-click in a lane (layer row): a new one-bar region there on the nearest
     * beat, fitted into the lane's gap. Over a region, the new one goes to the
     * lowest free layer above it (blended over it on the strip), so a second lane
     * can be started without dragging regions over each other.
     */
    ws.on("dblclick", (relativeX, relativeY) => {
      const duration = ws.getDuration();
      const time = relativeX * duration;
      const { ledRegions } = useWavesurferStore.getState();
      const lane = laneAtY(relativeY, laneCount(ledRegions));
      const layer = layerForNewRegion(ledRegions, lane, time * 1000);
      if (layer === null) {
        toast.error(`Every layer is taken there (${MAX_REGION_LAYER + 1} regions at once at most)`);
        return;
      }
      const gap = gapOnLayer(ledRegions, layer, time * 1000, duration * 1000);
      const prevEnd = gap.fromMs / 1000;
      const nextStart = gap.toMs / 1000;

      let start = Math.max(prevEnd, snapTime(time, false));
      // snapped onto the next region: from the beat before it
      const latest = nextStart - MIN_FREE_LENGTH_S;
      if (start > latest) start = Math.max(prevEnd, beatTimes.findLast((t) => t <= latest) ?? 0);
      const startIndex = beatTimes.length ? nearestIndex(beatTimes, start) : -1;
      const barEnd =
        startIndex >= 0 && startIndex + 4 < beatTimes.length
          ? beatTimes[startIndex + 4]
          : start + beatInterval * 4;
      const end = Math.min(nextStart, barEnd);
      if (!(end - start >= MIN_FREE_LENGTH_S)) return;

      const region = addRegion(crypto.randomUUID(), start, end);
      if (!persistRegion(region, layer)) {
        region.remove();
        return;
      }
      selectRegion(region);
    });

    return () => {
      disposed = true;
      if (regionsLoaded)
        left = {
          songId,
          timeS: ws.getCurrentTime(),
          pxPerSec: ws.options.minPxPerSec ?? MIN_PX_PER_SEC,
          scroll: scrolledTo,
          regionId: useWavesurferStore.getState().selectedRegion?.id
        };
      stopCatalogWatch?.();
      stopShowWatch?.();
      stopDevControl?.();
      stopFocusLoop();
      window.removeEventListener("pointerdown", boxDown, true);
      window.removeEventListener("pointermove", boxMove, true);
      window.removeEventListener("pointerup", boxUp, true);
      box?.el?.remove();
      cancelAnimationFrame(boxFrame);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointermove", handlePointerMove, true);
      window.removeEventListener("pointerup", endGesture, true);
      window.removeEventListener("pointercancel", endGesture, true);
      window.removeEventListener("blur", handleBlur);
      endGesture();
      curveDrag.hold = null;
      curveDrag.active = false;
      stopViewFollow();
      unsubscribeSelection();
      clearInterval(syncTimer);
      unsubscribeLabels();
      minimap.dispose();
      stopHistory();
      setHistoryApplier(null);
      stopFollowDeck();
      unsubscribeTheme();
      api.ledStop.mutate().catch(logError);
      destroy();
      audio.destroy();
    };
  }, [song.data]);

  if (song.isLoading) return <WaveformSkeleton label="Reading the song…" />;

  if (song.isError && !song.data) {
    return (
      <LoadError
        title="Could not open this song"
        detail={song.error.message}
        onRetry={() => void song.refetch()}
      />
    );
  }

  return (
    // the waveform is built under the placeholder, which covers it until it is drawn
    <div className="relative">
      <div
        ref={containerRef}
        className={loading || audioError ? "invisible min-h-40" : undefined}
      />
      {loading && <WaveformSkeleton {...loading} className="absolute inset-x-0 top-0 bg-card" />}
      {audioError && (
        <LoadError
          title="Could not load the audio"
          detail={`${audioError}. Is the file still where rekordbox has it?`}
          className="absolute inset-x-0 top-0 bg-card"
        />
      )}
    </div>
  );
};
