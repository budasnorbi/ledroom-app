import { useQuery } from "@tanstack/react-query";
import type { Rgb } from "@backend/nest/features/led/led.types";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { tempoOf } from "@backend/nest/features/led/tempo";
import { isArrangementReview } from "../utils/arrangement-review";
import { FC, useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import Minimap from "wavesurfer.js/dist/plugins/minimap.js";
import Regions from "wavesurfer.js/dist/plugins/regions.js";
import WebAudioPlayer from "wavesurfer.js/dist/webaudio.js";
import { useThemeStore } from "../store/theme.store";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { useDjStore } from "../store/dj.store";
import { curveDrag } from "../utils/timeline-view";
import { resetHistory, setHistoryApplier, stopHistory } from "../utils/region-history";
import { bankPalette } from "../utils/effect-bank";
import { useSongColors } from "../utils/use-song-main-color";
import { hsvToRgb } from "@backend/nest/features/led/song-palette";
import { readThemeColors } from "../utils/theme";
import { fetchShowCatalog } from "../utils/show-device";
import { LoadError, WaveformSkeleton } from "./ui/loading";
import { createBeatLines, fadeBeatLines } from "./waveform/beat-lines";
import { beatSnap } from "./waveform/beat-snap";
import { boxSelect } from "./waveform/box-select";
import { drawCoarse } from "./waveform/coarse-wave";
import { devCommands } from "./waveform/dev-commands";
import { focusLoop } from "./waveform/focus-loop";
import { followDeck } from "./waveform/follow-deck";
import { heardTimeOf } from "./waveform/heard-time";
import { showHistory } from "./waveform/history-view";
import { setupMinimap } from "./waveform/minimap";
import { newRegionOnDoubleClick } from "./waveform/new-region";
import { outsideShows } from "./waveform/outside-shows";
import { regionClicks } from "./waveform/region-clicks";
import { regionCopies } from "./waveform/region-copies";
import { regionDrag } from "./waveform/region-drag";
import { regionEdits, type OpenSong } from "./waveform/region-edits";
import { regionNudge } from "./waveform/region-nudge";
import { regionOutlines } from "./waveform/region-outlines";
import { regionSaves } from "./waveform/region-saves";
import { regionSelection } from "./waveform/region-selection";
import { timelineShortcuts } from "./waveform/shortcuts";
import { playerTransport } from "./waveform/transport";
import { viewEdge } from "./waveform/view-edge";
import { viewFollow } from "./waveform/view-follow";

const MIN_PX_PER_SEC = 100;

/** Waveform height (px): regions are drawn over it, one row per layer in use. */
const WAVEFORM_HEIGHT = 200;

/** Minimap height (px): the song overview, showing its detected structure instead of a waveform. */
const MINIMAP_HEIGHT = 44;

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

    const beatLines = createBeatLines(
      beatGrid.beats,
      encoderDelayMs,
      beatInterval,
      timeOffset,
      WAVEFORM_HEIGHT,
      theme
    );

    // PLUGINS
    drawCoarse(ws);
    ws.registerPlugin(minimapPlugin);
    ws.registerPlugin(beatLines);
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

    const refadeBeatLines = fadeBeatLines(ws, beatLines, beatInterval, MIN_PX_PER_SEC, () => theme);

    const {
      setFollow,
      holdAutoScroll,
      dispose: stopViewFollow
    } = viewFollow(ws, containerRef.current);
    curveDrag.hold = holdAutoScroll;
    const minimap = setupMinimap(ws, minimapPlugin, theme, { setFollow, holdAutoScroll });

    const { previewAt, seekQuietly, dispose: stopTransport } = playerTransport(ws, heardTimeMs);

    const open: OpenSong = { songId, disposed: false, loaded: false, replacements: 0 };
    const saves = regionSaves();
    const snap = beatSnap(ws, beatGrid.beats, encoderDelayMs, beatInterval, timeOffset);
    const selection = regionSelection(ws, regionsPlugin, setFollow);
    const edge = viewEdge(ws, setFollow);
    const box = boxSelect(ws, regionsPlugin, edge);
    const outlines = regionOutlines(ws, regionsPlugin, () => theme, box.isDrawn);

    /** Re-read the theme tokens and recolor waveform, minimap, grid and selection. */
    const applyThemeColors = () => {
      theme = readThemeColors();
      minimap.applyTheme(theme);
      ws.setOptions({
        waveColor: [theme.waveformTop, theme.waveformBottom],
        progressColor: [theme.waveformProgressTop, theme.waveformProgressBottom],
        cursorColor: theme.playhead
      });
      refadeBeatLines();
      outlines.highlightRegion(useWavesurferStore.getState().selectedRegion, true);
    };
    const unsubscribeTheme = useThemeStore.subscribe((state, prev) => {
      if (state.resolved !== prev.resolved) applyThemeColors();
    });

    const { selectRegion } = selection;
    const edits = regionEdits(regionsPlugin, open, newColors, saves, outlines, selectRegion);
    const copies = regionCopies(ws, regionsPlugin, songId, heardTimeMs, saves.save, snap, edits);
    const nudgeRegion = regionNudge(ws, regionsPlugin, snap, edits);
    const loop = focusLoop(ws);
    const stopDevControl = devCommands(ws, regionsPlugin, loop, previewAt);
    const drag = regionDrag(ws, regionsPlugin, {
      beatInterval,
      holdAutoScroll,
      snap,
      edge,
      selection,
      edits
    });
    const stopClicks = regionClicks(ws, regionsPlugin, selection, drag.movedGroup);
    const stopShortcuts = timelineShortcuts(ws, regionsPlugin, {
      songId,
      heardTimeMs,
      loop,
      selection,
      edits,
      copies,
      drag,
      nudgeRegion
    });
    const outside = outsideShows(regionsPlugin, open, saves, edits.undoAction);

    /** The view's scroll (px): when the song closes, its elements are gone already. */
    let scrolledTo = 0;
    ws.on("scroll", (_from, _to, scrollLeft) => (scrolledTo = scrollLeft));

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
      snap.buildFallbackGrid(duration);
      api.ledListRegions
        .query({ songId })
        .then((stored) => {
          if (open.disposed) return;
          for (const data of stored) {
            useWavesurferStore.getState().setLedRegion(data);
            edits.addRegion(data.id, data.startMs / 1000, data.endMs / 1000);
          }
          // effect names need the show device's catalog: label again once it is loaded
          fetchShowCatalog().then(outside.takeSavedRegions).catch(logError);
          // undo history starts with the song as loaded
          // regions saved on an upper lane without overlapping anything move down
          edits.repack();
          resetHistory();
          open.loaded = true;
          // not over a seek or playback started meanwhile; in DJ mode deck 1 sets the time
          if (left?.songId !== songId || ws.getCurrentTime() || useDjStore.getState().enabled)
            return;
          ws.zoom(left.pxPerSec);
          seekQuietly(left.timeS);
          ws.setScroll(left.scroll);
          const { regionId } = left;
          setSelectedRegion(regionsPlugin.getRegions().find((r) => r.id === regionId) ?? null);
        })
        .catch(logError);
    });

    const stopFollowDeck = followDeck(ws, songId, encoderDelayMs);

    showHistory(ws, regionsPlugin, saves, edits, outlines.paintGroupFrame, previewAt);
    newRegionOnDoubleClick(ws, beatInterval, snap, edits, selectRegion);

    return () => {
      open.disposed = true;
      if (open.loaded)
        left = {
          songId,
          timeS: ws.getCurrentTime(),
          pxPerSec: ws.options.minPxPerSec ?? MIN_PX_PER_SEC,
          scroll: scrolledTo,
          regionId: useWavesurferStore.getState().selectedRegion?.id
        };
      outside.dispose();
      stopDevControl?.();
      loop.dispose();
      box.dispose();
      stopShortcuts();
      stopClicks();
      drag.dispose();
      curveDrag.hold = null;
      curveDrag.active = false;
      stopViewFollow();
      outlines.dispose();
      stopTransport();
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
