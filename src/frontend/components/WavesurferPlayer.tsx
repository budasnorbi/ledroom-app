import { useQuery } from "@tanstack/react-query";
import type { Region as LedRegion, Rgb } from "@backend/nest/features/led/led.types";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { alignToBars, fitAutomation, fitPeriod } from "@backend/nest/features/led/automation";
import { MAX_REGION_LAYER } from "@backend/nest/features/led/led.constants";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { FC, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import WaveSurfer from "wavesurfer.js";
import Minimap from "wavesurfer.js/dist/plugins/minimap.js";
import Regions, { Region } from "wavesurfer.js/dist/plugins/regions.js";
import WebAudioPlayer from "wavesurfer.js/dist/webaudio.js";
import { useThemeStore } from "../store/theme.store";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { deckTimeMs, useDjStore } from "../store/dj.store";
import { lastPointerArea } from "../utils/pointer-area";
import { isTypingTarget } from "../utils/shortcut-target";
import { redo, resetHistory, setHistoryApplier, stopHistory, undo } from "../utils/region-history";
import { energyBetween } from "../utils/song-structure";
import { generatedColors } from "../utils/show-generator";
import { useSongAudio } from "../utils/use-song-audio";
import { useSongMainColor } from "../utils/use-song-main-color";
import { MARK_COLOR_TOKEN } from "./SectionMarks";
import { FOCUS_MAX_PX_PER_SEC, zoomAround } from "../utils/timeline-view";
import { effectIssue, effectIssueText } from "../utils/effect-status";
import { regionSpanText } from "../utils/region-span";
import { alphaOf, readThemeColors, withAlpha } from "../utils/theme";
import { clashes, freeLayer, packLayers } from "../utils/region-clash";
import { gapOnLayer, laneAtY, laneCount, layerForNewRegion } from "../utils/region-lanes";
import { copyParent, promoteChildren } from "@backend/nest/features/led/region-links";
import TimelinePatched from "../utils/timeline-patched";
import { LoadError, WaveformSkeleton } from "./ui/loading";

const MIN_PX_PER_SEC = 100;

/** Grid lines closer together than GRID_HIDE_PX are hidden, fully shown from GRID_FULL_PX apart. */
const GRID_HIDE_PX = 10;
const GRID_FULL_PX = 40;

/** Space left and right of a focused region (L), as a share of its length. */
const FOCUS_MARGIN = 0.03;
/** How long the "Region deleted" toast (with Undo) stays. */
const UNDO_TOAST_MS = 6000;

/** Max time between the two right-clicks of a "double right-click" (region delete). */
const DOUBLE_RIGHT_CLICK_MS = 400;

/** How often the renderer re-anchors the backend transport clock while playing. */
const SYNC_INTERVAL_MS = 250;
/** After undo/redo, its regions are saved once more after this delay (ms), past every edit debounce. */
const HISTORY_RESAVE_MS = 400;

/** Below this on-screen beat spacing (px), snapping coarsens from beats to bars. */
const MIN_BEAT_PX = 12;

/** Shortest region allowed while snapping is bypassed (Shift held), in seconds. */
const MIN_FREE_LENGTH_S = 0.05;

/** Distance from the view edge (px) where dragging a region starts scrolling the view. */
const EDGE_SCROLL_ZONE_PX = 48;

/** Scroll speed (px per frame) with the pointer at, or past, the view edge. */
const EDGE_SCROLL_MAX_PX = 24;

/** Width of the region resize handles; the plugin default (6px) is hard to grab. */
const HANDLE_WIDTH = "10px";

/** Waveform height (px): regions are drawn over it, one row per layer in use. */
const WAVEFORM_HEIGHT = 200;

/** Minimap height (px): the song overview, showing its detected structure instead of a waveform. */
const MINIMAP_HEIGHT = 44;
/** Height (px) of the minimap's top row showing the hand-marked sections (marking mode). */
const MARKS_ROW_PX = 8;
/** Opacity of the structure bars in the minimap: drops and builds stand out, calm parts recede. */
const STRUCTURE_ALPHA = { calm: 0.25, build: 0.55, drop: 0.5 };

/** Regions copied with Ctrl+C (their data), pasted with Ctrl+V; kept across songs while the app runs. */
let regionClipboard: LedRegion[] = [];

/** Region energy shown as calm blue (at or below the first value) to red (at or above the second). */
const ENERGY_HUE_RANGE: [number, number] = [0.3, 0.9];
const CALM_HUE = 230;

/**
 * Region tint from the energy of the music under it: blue for calm parts over
 * green and yellow to red for the loudest. Until the song's audio is analysed,
 * a stable hue from the region id.
 */
export const regionColor = (id: string, selected = false) => {
  const { ledRegions, songEnergy } = useWavesurferStore.getState();
  const region = ledRegions[id];
  const energy =
    region && songEnergy
      ? energyBetween(songEnergy.beatMs, songEnergy.energy, region.startMs, region.endMs)
      : null;
  let h = 0;
  if (energy !== null) {
    const [low, high] = ENERGY_HUE_RANGE;
    h = CALM_HUE * (1 - Math.max(0, Math.min(1, (energy - low) / (high - low))));
  } else for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsla(${h}, 75%, 55%, ${selected ? 0.5 : 0.3})`;
};

/** Index of the entry in the ascending `times` closest to `t` (binary search). */
const nearestIndex = (times: number[], t: number) => {
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && t - times[lo - 1] <= times[lo] - t ? lo - 1 : lo;
};

/**
 * Region name on the waveform, followed by its effect's name (when known) in a lighter
 * weight; `warning` (an effect issue) marks the effect in red. `title` = the full
 * description shown on hover (labels of narrow regions are cut off).
 */
export const showLabel = (
  region: Region,
  label: string | undefined,
  effect?: string,
  { title, warning }: { title?: string; warning?: string } = {}
) => {
  if (region.element) region.element.title = title ?? "";
  if (!label) return region.setContent("");
  const el = document.createElement("div");
  el.textContent = label;
  if (effect) {
    const fx = document.createElement("span");
    fx.textContent = ` · ${warning ? "⚠ " : ""}${effect}`;
    fx.style.fontWeight = "400";
    if (warning) fx.style.color = "var(--destructive)";
    else fx.style.opacity = "0.75";
    el.append(fx);
  }
  Object.assign(el.style, {
    // As wide as the text (at most the region): the plugin pushes labels whose boxes
    // overlap an earlier region's label down, and a full-width box always touched
    // the neighbour's.
    display: "inline-block",
    maxWidth: "100%",
    boxSizing: "border-box",
    padding: "6px 6px 2px",
    fontSize: "11px",
    fontWeight: "600",
    color: "var(--foreground)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    pointerEvents: "none"
  });
  region.setContent(el);
};

const styleHandles = (region: Region) => {
  region.element?.querySelectorAll<HTMLElement>('[part*="region-handle"]').forEach((handle) => {
    handle.style.width = HANDLE_WIDTH;
    // Invisible edge lines; the handle keeps its width, so the edges stay grabbable.
    handle.style.borderColor = "transparent";
  });
};

interface Props {
  songId: string;
}

export const WavesurferPlayer: FC<Props> = ({ songId }) => {
  const song = useQuery(trpc.getSong.queryOptions({ ID: songId }));
  // read when a region is drawn (the waveform's handlers are set up once per song)
  const mainColor = useRef<Rgb | null>(null);
  mainColor.current = useSongMainColor(songId);
  // the song's audio signals for the preview (mix bands computed once per song)
  useSongAudio(songId);

  const containerRef = useRef<HTMLDivElement>(null);
  const { setWs, setRegionsPlugin, setSelectedRegion, destroy } = useWavesurferStore();
  /** What the waveform is waiting for (null = ready): shown over a placeholder. */
  const [loading, setLoading] = useState<{ label: string; percent?: number } | null>(null);
  /** The audio could not be loaded or decoded (file moved, format not supported). */
  const [audioError, setAudioError] = useState<string | null>(null);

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
    /**
     * Song time (ms) the listener hears now. The player's own time only advances in
     * audio-callback steps (~10 ms on Windows) and is ahead of the speakers by the
     * output latency (sound card, more with Bluetooth). The audio clock's output
     * timestamp gives the moment actually being played, and performance.now()
     * interpolates between callbacks, so the lights follow the sound smoothly.
     */
    const player = audio as unknown as {
      paused: boolean;
      playbackPosition: number;
      playStartTime: number;
      audioContext: AudioContext;
    };
    const heardTimeMs = () => {
      if (player.paused) return audio.currentTime * 1000;
      const ctx = player.audioContext;
      const ts = ctx.getOutputTimestamp();
      if (!ts.contextTime || ts.performanceTime === undefined) {
        const latencyS = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
        return Math.max(0, (audio.currentTime - latencyS) * 1000);
      }
      const songS =
        player.playbackPosition +
        (ts.contextTime - player.playStartTime) +
        (performance.now() - ts.performanceTime) / 1000;
      return Math.max(0, songS * 1000);
    };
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
    ws.registerPlugin(minimapPlugin);
    ws.registerPlugin(timelinePlugin);
    ws.registerPlugin(regionsPlugin);

    setWs(ws);
    setRegionsPlugin(regionsPlugin);
    useWavesurferStore.getState().setBpm(song.data.beatGrid.bpm || null);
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

    // --- playhead follow (wavesurfer `autoScroll`) ---
    // Following the playhead fights the user: after zooming at the mouse or scrolling away, the
    // next playback frame throws the view back to the playhead. Like a DAW, a manual zoom/scroll
    // detaches the view; it re-attaches once the playhead is visible again, or on play/seek.
    // Drags (regions, minimap) also hold it off. `ws.options` is the object the renderer reads;
    // `ws.setOptions` would re-render the whole waveform.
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
    // Vertical wheel zooms around the pointer (animated, shared with the curve lanes);
    // horizontal wheel / trackpad scrolling stays native scroll. Both detach the view.
    const handleWheel = (e: WheelEvent) => {
      setFollow(false);
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      const view = ws.getWrapper().parentElement?.getBoundingClientRect();
      if (view) zoomAround(ws, e.clientX - view.left, e.deltaY, e.deltaMode);
    };
    containerRef.current.addEventListener("wheel", handleWheel, { passive: false });

    // --- minimap: drag the visible-window overlay to scroll ---
    // The plugin only seeks on click; its overlay ignores the pointer. Dragging inside the
    // overlay moves the view keeping the grab point; pressing outside centres the view there
    // and keeps dragging. A plain click still seeks, a drag never does.
    const minimap = minimapPlugin as unknown as {
      minimapWrapper: HTMLElement;
      overlay: HTMLElement;
    };
    let minimapDrag: { pointerId: number; grab: number; moved: boolean; released: boolean } | null =
      null;

    Object.assign(minimap.overlay.style, {
      border: `1px solid ${theme.minimapOverlayBorder}`,
      borderRadius: "2px",
      boxSizing: "border-box",
      minWidth: "6px",
      // no slide: a zoom redraws first and scrolls after, so the plugin's eased
      // transition showed the window gliding off and back; zooms come per frame anyway
      transition: "none"
    });

    /** Hit test against the drawn overlay (padded), so a tiny window at deep zoom stays grabbable. */
    const overOverlay = (clientX: number) => {
      const rect = minimap.overlay.getBoundingClientRect();
      return clientX >= rect.left - 4 && clientX <= rect.right + 4;
    };

    /** Pointer position as a fraction of the whole song, and the visible window's fraction. */
    const minimapMetrics = (clientX: number) => {
      const rect = minimap.minimapWrapper.getBoundingClientRect();
      const total = ws.getWrapper().scrollWidth || 1;
      return {
        at: rect.width ? (clientX - rect.left) / rect.width : 0,
        start: ws.getScroll() / total,
        size: ws.getWidth() / total,
        total
      };
    };

    const handleMinimapDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const { at, start, size } = minimapMetrics(e.clientX);
      if (size >= 1) return; // whole song visible, nothing to scroll
      const inside = overOverlay(e.clientX);
      minimapDrag = {
        pointerId: e.pointerId,
        grab: inside ? Math.max(0, Math.min(size, at - start)) : size / 2,
        moved: false,
        released: false
      };
      holdAutoScroll(true);
      minimap.minimapWrapper.setPointerCapture(e.pointerId);
      minimap.minimapWrapper.style.cursor = "grabbing";
    };

    const handleMinimapMove = (e: PointerEvent) => {
      const { at, size, total } = minimapMetrics(e.clientX);
      if (!minimapDrag) {
        minimap.minimapWrapper.style.cursor =
          size < 1 && overOverlay(e.clientX) ? "grab" : "pointer";
        return;
      }
      if (e.pointerId !== minimapDrag.pointerId) return;
      if (!minimapDrag.moved) setFollow(false);
      minimapDrag.moved = true;
      ws.setScroll(Math.max(0, Math.min(1 - size, at - minimapDrag.grab)) * total);
    };

    const handleMinimapUp = (e: PointerEvent) => {
      if (!minimapDrag || e.pointerId !== minimapDrag.pointerId || minimapDrag.released) return;
      minimapDrag.released = true;
      holdAutoScroll(false);
      minimap.minimapWrapper.style.cursor = "";
      // Keep the flag one tick so the trailing click (seek) can be swallowed after a drag.
      const drag = minimapDrag;
      setTimeout(() => minimapDrag === drag && (minimapDrag = null));
      if (!drag.moved) minimapDrag = null;
    };

    const handleMinimapClick = (e: MouseEvent) => {
      if (!minimapDrag?.moved) return;
      e.stopPropagation();
      minimapDrag = null;
    };

    minimap.minimapWrapper.addEventListener("pointerdown", handleMinimapDown);
    minimap.minimapWrapper.addEventListener("pointermove", handleMinimapMove);
    minimap.minimapWrapper.addEventListener("pointerup", handleMinimapUp);
    minimap.minimapWrapper.addEventListener("pointercancel", handleMinimapUp);
    minimap.minimapWrapper.addEventListener("click", handleMinimapClick, true);

    minimap.minimapWrapper.style.position = "relative";

    // --- minimap: the detected structure (song-structure.ts) ---
    // One bar per beat, as tall as its energy and colored by section (calm, build,
    // drop); red ticks for breaks inside drops.
    const minimapStructure = document.createElement("canvas");
    Object.assign(minimapStructure.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      pointerEvents: "none"
    });
    // under the plugin's view-window overlay
    minimap.minimapWrapper.prepend(minimapStructure);
    minimap.minimapWrapper.title =
      "Song overview: bars = energy (grey calm, amber build, blue drop) · red ticks = breaks";
    const drawMinimapStructure = () => {
      const wrapper = minimap.minimapWrapper;
      const dpr = window.devicePixelRatio || 1;
      const w = wrapper.clientWidth;
      const h = wrapper.clientHeight;
      minimapStructure.width = Math.round(w * dpr);
      minimapStructure.height = Math.round(h * dpr);
      const ctx = minimapStructure.getContext("2d");
      const song = useWavesurferStore.getState().songEnergy;
      const duration = ws.getDuration();
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);
      if (!song || !duration) return;
      const { beatMs, structure } = song;
      const css = getComputedStyle(document.documentElement);
      const color = (token: string) => css.getPropertyValue(token).trim();
      const kindColor = {
        calm: color("--muted-foreground"),
        build: color("--warning"),
        drop: color("--primary")
      };
      const xOf = (ms: number) => (ms / 1000 / duration) * w;
      const beats = Math.min(beatMs.length, structure.kind.length);
      const nextX = (i: number) =>
        i + 1 < beats
          ? xOf(beatMs[i + 1])
          : xOf(beatMs[i]) + (xOf(beatMs[i]) - xOf(beatMs[i - 1] ?? 0));
      for (let i = 0; i < beats; i++) {
        const kind = structure.kind[i];
        const x = xOf(beatMs[i]);
        const bh = Math.max(1, structure.energy[i] * h);
        ctx.globalAlpha = STRUCTURE_ALPHA[kind];
        ctx.fillStyle = kindColor[kind];
        ctx.fillRect(x, h - bh, Math.max(0.5, nextX(i) - x), bh);
      }
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = color("--destructive");
      for (let i = 0; i < beats; i++) {
        if (structure.gap[i])
          ctx.fillRect(xOf(beatMs[i]), 0, Math.max(1, nextX(i) - xOf(beatMs[i])), 3);
      }
      // marking mode: the hand-marked sections as a top row, a tick at each mark
      const marks = useWavesurferStore.getState().sectionMarks;
      if (marks) {
        const end = xOf(duration * 1000);
        marks.forEach((m, i) => {
          const x = xOf(beatMs[Math.min(m.beat, beatMs.length - 1)]);
          const next = marks[i + 1];
          const x2 = next ? xOf(beatMs[Math.min(next.beat, beatMs.length - 1)]) : end;
          ctx.globalAlpha = m.kind === "intro" || m.kind === "outro" ? 0.35 : 0.85;
          ctx.fillStyle = color(MARK_COLOR_TOKEN[m.kind]);
          ctx.fillRect(x, 0, x2 - x, MARKS_ROW_PX);
          ctx.globalAlpha = 1;
          ctx.fillStyle = color("--foreground");
          ctx.fillRect(x, 0, 1, h);
        });
      }
      ctx.globalAlpha = 1;
    };
    ws.on("ready", drawMinimapStructure);
    const minimapResize = new ResizeObserver(drawMinimapStructure);
    minimapResize.observe(minimap.minimapWrapper);

    const unsubscribeMinimapStructure = useWavesurferStore.subscribe((state, prev) => {
      if (state.songEnergy !== prev.songEnergy || state.sectionMarks !== prev.sectionMarks)
        drawMinimapStructure();
    });

    // --- backend transport: the audio heard here is the master clock ---
    let lastSyncMs = 0;
    ws.on("play", () => {
      // DJ mode: the sound comes from rekordbox, this player only shows deck 1
      if (useDjStore.getState().enabled) return ws.pause();
      api.ledPlay.mutate({ fromMs: heardTimeMs() }).catch(logError);
    });
    /**
     * While paused with live preview on, show the still frame of the region under
     * `timeMs` (device + Stage view); outside every region, stop the preview.
     */
    const previewAt = (timeMs: number) => {
      const { livePreview, ledRegions, setPreviewClock } = useWavesurferStore.getState();
      if (!livePreview) return;
      const hit = Object.values(ledRegions).find((r) => timeMs >= r.startMs && timeMs < r.endMs);
      if (!hit?.deviceId) {
        setPreviewClock(null);
        api.wledEndPreview.mutate().catch(logError);
        return;
      }
      setPreviewClock({ regionId: hit.id, atMs: timeMs });
      api.wledPreview
        .mutate({
          deviceId: hit.deviceId,
          segId: hit.segId,
          effect: hit.effect,
          anchor: {
            regionStartMs: hit.startMs,
            atMs: timeMs,
            notes: hit.effect.follow ? hit.notes : undefined
          },
          automation: hit.automation,
          allStrips: hit.allStrips,
          // on its overlay segment with its blend, as playback shows it
          layer: hit.layer
        })
        .catch(logError);
    };

    ws.on("pause", () => {
      // The backend switches off what playback turned on; with live preview on,
      // the region at the pause point shows its frame of that moment.
      api.ledPause.mutate().catch(logError);
      previewAt(ws.getCurrentTime() * 1000);
    });
    ws.on("seeking", (timeS) => {
      // DJ mode moves the cursor every frame to follow rekordbox: nothing to send
      if (useDjStore.getState().enabled) return;
      api.ledSeek.mutate({ timeMs: timeS * 1000 }).catch(logError);
      if (!ws.isPlaying()) previewAt(timeS * 1000);
    });
    ws.on("timeupdate", () => {
      const now = performance.now();
      if (!ws.isPlaying() || now - lastSyncMs < SYNC_INTERVAL_MS) return;
      lastSyncMs = now;
      api.ledSync.mutate({ timeMs: heardTimeMs() }).catch(logError);
    });

    // --- region persistence ---
    let defaultDeviceId = "";
    api.wledListDevices
      .query()
      .then((devices) => {
        defaultDeviceId = devices[0]?.id ?? "";
        if (!defaultDeviceId) return;
        // Regions created before the device list arrived were saved without a device.
        const store = useWavesurferStore.getState();
        for (const data of Object.values(store.ledRegions)) {
          if (data.songId !== songId || data.deviceId) continue;
          const fixed = { ...data, deviceId: defaultDeviceId };
          store.setLedRegion(fixed);
          api.ledUpsertRegion.mutate(fixed).catch(logError);
        }
      })
      .catch(logError);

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
          // the device list may have changed since the song loaded (first strip added)
          deviceId:
            queryClient.getQueryData(trpc.wledListDevices.queryKey())?.[0]?.id ?? defaultDeviceId,
          segId: 0,
          // the same look on every strip unless the region is given one strip
          allStrips: true,
          // the song's main color with black accents, like generated regions
          effect: mainColor.current
            ? { ...DEFAULT_WLED_EFFECT, col: generatedColors(mainColor.current) }
            : DEFAULT_WLED_EFFECT
        }),
        id: region.id,
        songId,
        startMs: region.start * 1000,
        endMs: region.end * 1000
      };
      if (existing?.automation) {
        data.automation = fitAutomation(
          existing.automation,
          existing,
          data,
          store.bpm ? 60000 / store.bpm : undefined
        );
      }
      data.effect = fitPeriod(data.effect, data.endMs - data.startMs, store.bpm);
      data.effect = alignToBars(data.effect, data.startMs, store.beatTimesMs, store.barTimesMs[0]);
      const layer = freeLayer(store.ledRegions, data);
      if (layer === null) {
        toast.error(`Every layer is taken there (${MAX_REGION_LAYER + 1} regions at once at most)`);
        return false;
      }
      data.layer = layer || undefined;
      store.setLedRegion(data);
      api.ledUpsertRegion.mutate(data).catch(logError);
      return true;
    };

    // --- beat grid: snap targets in seconds, ascending ---
    // The analysed beats are the source of truth (they follow tempo changes); a constant grid
    // from the first BPM is only the fallback for songs without per-beat data.
    const beatTimes = beatGrid.beats.map((b) => (b.offsetMs - encoderDelayMs) / 1000);
    const barTimes = beatGrid.beats
      .filter((b) => b.beatWithinBar === 1)
      .map((b) => (b.offsetMs - encoderDelayMs) / 1000);

    const buildFallbackGrid = (duration: number) => {
      if (beatTimes.length || !(beatInterval > 0)) return;
      for (let i = 0, t = timeOffset; t <= duration; i++, t = timeOffset + i * beatInterval) {
        if (t < 0) continue;
        beatTimes.push(t);
        if (i % 4 === 0) barTimes.push(t);
      }
    };

    const gridTimes = (bars: boolean) => (bars && barTimes.length ? barTimes : beatTimes);

    const snapTime = (t: number, bars: boolean) => {
      const times = gridTimes(bars);
      return times.length ? times[nearestIndex(times, t)] : t;
    };

    /** Snap to bars instead of beats when beats are too dense on screen to aim at. */
    const isZoomedOut = () => {
      const duration = ws.getDuration();
      if (!duration || !(beatInterval > 0)) return false;
      return (ws.getWrapper().scrollWidth / duration) * beatInterval < MIN_BEAT_PX;
    };

    // --- region positions ---
    /** Position of each region before the current gesture, to detect real changes. */
    const settled = new WeakMap<Region, { start: number; end: number }>();
    const settle = (region: Region) =>
      settled.set(region, { start: region.start, end: region.end });

    const selectRegion = (region: Region) => {
      if (useWavesurferStore.getState().selectedRegion?.id === region.id) return;
      setSelectedRegion(region);
    };

    // The region the playhead enters becomes the selected one (playback, seeking,
    // DJ mode). Only on entering: a region picked by hand stays selected until the
    // playhead reaches the next one. Overlapping regions: the one that started last.
    let regionUnderCursor: string | null = null;
    ws.on("timeupdate", (timeS) => {
      const t = timeS * 1000;
      let hit: LedRegion | null = null;
      for (const r of Object.values(useWavesurferStore.getState().ledRegions)) {
        if (t >= r.startMs && t < r.endMs && (!hit || r.startMs > hit.startMs)) hit = r;
      }
      const id = hit?.id ?? null;
      if (id === regionUnderCursor) return;
      regionUnderCursor = id;
      // a selection of several regions (Ctrl / Shift + click) stays
      if (useWavesurferStore.getState().selectedIds.length > 1) return;
      const region = id ? regionsPlugin.getRegions().find((r) => r.id === id) : undefined;
      if (region) selectRegion(region);
    });

    const highlightRegion = (region: Region | null, selected: boolean) => {
      if (!region?.element) return;
      region.setOptions({ color: regionColor(region.id, selected) });
      region.element.style.boxShadow = selected ? `inset 0 0 0 2px ${theme.regionRing}` : "";
      region.element.dataset.selected = selected ? "1" : "";
    };

    /**
     * Link groups (an original and its linked copies) by the original's id: a
     * letter (A, B, … by the originals' order in the song) and a color each.
     */
    const linkGroups = () => {
      const regions = Object.values(useWavesurferStore.getState().ledRegions);
      const originals = [...new Set(regions.flatMap((r) => (r.parentId ? [r.parentId] : [])))]
        .map((id) => useWavesurferStore.getState().ledRegions[id])
        .filter((r): r is LedRegion => !!r)
        .sort((a, b) => a.startMs - b.startMs);
      return new Map(
        originals.map((r, i) => [
          r.id,
          {
            letter: i < 26 ? String.fromCharCode(65 + i) : String(i + 1),
            // golden-angle hues: neighbouring groups get far-apart colors
            color: `hsl(${Math.round((i * 137.5 + 50) % 360)} 85% 55%)`
          }
        ])
      );
    };

    /** The link group being pointed at or selected: its regions get an outline in its color. */
    let shownGroup: string | null = null;

    /**
     * Shows each region's link group: a tag with the group's letter (filled on the
     * original, outlined on its copies), a stripe in the group's color along the
     * region's bottom (solid on the original, dashed on the copies). Regions of the
     * group under the pointer or selected
     * get an outline, so which regions belong together shows at a glance.
     */
    const refreshLinks = () => {
      const groups = linkGroups();
      const { ledRegions, selectedRegion } = useWavesurferStore.getState();
      const selected = selectedRegion ? ledRegions[selectedRegion.id] : undefined;
      const focus = shownGroup ?? (selected ? (selected.parentId ?? selected.id) : null);
      for (const region of regionsPlugin.getRegions()) {
        const el = region.element;
        const data = ledRegions[region.id];
        if (!el) continue;
        const groupId = data?.parentId ?? (data && groups.has(data.id) ? data.id : null);
        const group = groupId ? groups.get(groupId) : undefined;
        const original = !!group && !data?.parentId;

        let tag = el.querySelector<HTMLElement>("[data-link-tag]");
        if (!group) tag?.remove();
        else {
          if (!tag) {
            tag = document.createElement("div");
            tag.dataset.linkTag = "1";
            Object.assign(tag.style, {
              position: "absolute",
              left: `calc(${HANDLE_WIDTH} + 2px)`,
              bottom: "6px",
              zIndex: "3",
              minWidth: "16px",
              height: "16px",
              padding: "0 4px",
              boxSizing: "border-box",
              borderRadius: "8px",
              font: "700 10px/16px sans-serif",
              textAlign: "center",
              pointerEvents: "none"
            });
            el.append(tag);
          }
          tag.textContent = original ? group.letter : `${group.letter}↩`;
          tag.style.background = original ? group.color : "var(--background)";
          tag.style.color = original ? "#000" : group.color;
          tag.style.boxShadow = original ? "" : `inset 0 0 0 1.5px ${group.color}`;
        }

        let stripe = el.querySelector<HTMLElement>("[data-link-stripe]");
        if (!group) stripe?.remove();
        else {
          if (!stripe) {
            stripe = document.createElement("div");
            stripe.dataset.linkStripe = "1";
            Object.assign(stripe.style, {
              position: "absolute",
              left: "0",
              right: "0",
              bottom: "0",
              height: "3px",
              zIndex: "2",
              pointerEvents: "none"
            });
            el.append(stripe);
          }
          stripe.style.background = original
            ? group.color
            : `repeating-linear-gradient(90deg, ${group.color} 0 6px, transparent 6px 10px)`;
        }

        el.style.outline = group && groupId === focus ? `2px dashed ${group.color}` : "";
        el.style.outlineOffset = "-2px";
      }
    };

    /** Outlines the link group of the region under the pointer (null: the selected one's). */
    const showGroupOf = (regionId: string | null) => {
      const data = regionId ? useWavesurferStore.getState().ledRegions[regionId] : undefined;
      const next = data ? (data.parentId ?? data.id) : null;
      if (next === shownGroup) return;
      shownGroup = next;
      refreshLinks();
    };

    /** Re-read the theme tokens and recolor waveform, minimap, grid and selection. */
    const applyThemeColors = () => {
      theme = readThemeColors();
      drawMinimapStructure();
      ws.setOptions({
        waveColor: [theme.waveformTop, theme.waveformBottom],
        progressColor: [theme.waveformProgressTop, theme.waveformProgressBottom],
        cursorColor: theme.playhead
      });
      const mini = minimapPlugin as unknown as {
        options: Record<string, unknown>;
        overlay: HTMLElement;
      };
      Object.assign(mini.options, { overlayColor: theme.minimapOverlay });
      mini.overlay.style.backgroundColor = theme.minimapOverlay;
      mini.overlay.style.borderColor = theme.minimapOverlayBorder;
      setTimelineOpacity(lastMinPxPerSec);
      highlightRegion(useWavesurferStore.getState().selectedRegion, true);
    };
    const unsubscribeTheme = useThemeStore.subscribe((state, prev) => {
      if (state.resolved !== prev.resolved) applyThemeColors();
    });

    /** Name of a region's effect from its device's catalog ("Fest " left out, as in the picker). */
    const effectName = (data: LedRegion | undefined) =>
      data &&
      queryClient
        .getQueryData(trpc.wledGetCatalog.queryKey({ deviceId: data.deviceId }))
        ?.effects[data.effect.fx]?.replace(/^Fest /, "");
    const labelRegion = (region: Region, data: LedRegion | undefined) => {
      if (!data) return showLabel(region, undefined);
      const effect = effectName(data);
      const issue = effectIssue(
        data,
        queryClient.getQueryData(trpc.wledGetCatalog.queryKey({ deviceId: data.deviceId }))
      );
      const warning = issue ? effectIssueText(issue) : undefined;
      const title = [
        [data.label, effect].filter(Boolean).join(" · "),
        regionSpanText(data, useWavesurferStore.getState().barTimesMs),
        warning && `⚠ ${warning}`
      ]
        .filter(Boolean)
        .join("\n");
      showLabel(region, data.label, effect, { title, warning });
    };

    /**
     * Regions on higher layers (blended over the base on the strip) get rows of
     * their own, so overlapping regions all stay visible: the base layer on top,
     * each layer below it. Without layers a region takes the full height.
     */
    const layoutRows = () => {
      const { ledRegions } = useWavesurferStore.getState();
      const rows = 1 + Math.max(0, ...Object.values(ledRegions).map((r) => r.layer ?? 0));
      for (const region of regionsPlugin.getRegions()) {
        if (!region.element) continue;
        const layer = ledRegions[region.id]?.layer ?? 0;
        region.element.style.top = `${(layer / rows) * 100}%`;
        region.element.style.height = `${100 / rows}%`;
        region.element.dataset.layer = String(layer);
      }
    };

    // Keep region names and effects on the waveform in sync with edits (inspector, new regions).
    const unsubscribeLabels = useWavesurferStore.subscribe((state, prev) => {
      if (state.ledRegions === prev.ledRegions) return;
      layoutRows();
      for (const region of regionsPlugin.getRegions()) {
        const now = state.ledRegions[region.id];
        const before = prev.ledRegions[region.id];
        if (
          now?.label !== before?.label ||
          now?.effect.fx !== before?.effect.fx ||
          now?.effect.fxName !== before?.effect.fxName ||
          now?.deviceId !== before?.deviceId ||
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
      // tints follow the energy under each region: recolor when it or a region's times change
      if (
        !selection &&
        state.songEnergy === prev.songEnergy &&
        state.ledRegions === prev.ledRegions
      )
        return;
      for (const region of regionsPlugin.getRegions()) {
        const now = state.ledRegions[region.id];
        const before = prev.ledRegions[region.id];
        const moved = now?.startMs !== before?.startMs || now?.endMs !== before?.endMs;
        const selected = state.selectedIds.includes(region.id);
        if (
          state.songEnergy !== prev.songEnergy ||
          moved ||
          selected !== prev.selectedIds.includes(region.id)
        )
          highlightRegion(region, selected);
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
      for (const r of updates) api.ledUpsertRegion.mutate(r).catch(logError);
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
      for (const r of moved) api.ledUpsertRegion.mutate(r).catch(logError);
      return before;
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
        api.ledDeleteRegion.mutate({ id }).catch(logError);
        toast("Original deleted: its first linked copy is the original now", {
          duration: UNDO_TOAST_MS,
          action: { label: "Undo", onClick: () => !disposed && undo() }
        });
        return;
      }
      api.ledDeleteRegion.mutate({ id: region.id }).catch(logError);

      toast("Region deleted", {
        duration: UNDO_TOAST_MS,
        action: {
          label: "Undo",
          onClick: () => {
            if (disposed) return; // another song is loaded by now
            // regions that moved down when it went go back up (unless edited since), so
            // the restored region is under them again, not blended over them
            for (const was of lowered) {
              const now = useWavesurferStore.getState().ledRegions[was.id];
              if (!now || now.layer === was.layer) continue;
              const back = { ...now, layer: was.layer };
              if (clashes(useWavesurferStore.getState().ledRegions, back)) continue;
              useWavesurferStore.getState().setLedRegion(back);
              api.ledUpsertRegion.mutate(back).catch(logError);
            }
            const layer = data ? freeLayer(useWavesurferStore.getState().ledRegions, data) : 0;
            if (layer === null) {
              toast.error("Can't restore: every layer is taken there now");
              return;
            }
            // Same id, times and effect, so it is the same region again.
            const restored = addRegion(id, start, end);
            if (data) {
              const back = { ...data, layer: layer || undefined };
              useWavesurferStore.getState().setLedRegion(back);
              api.ledUpsertRegion.mutate(back).catch(logError);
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
      const store = useWavesurferStore.getState();
      const durationMs = ws.getDuration() * 1000;
      const first = Math.min(...sources.map((r) => r.startMs));
      const last = Math.max(...sources.map((r) => r.endMs));
      // the copies stay inside the song
      const offset = Math.max(-first, Math.min(durationMs - last, desiredMs - first));
      const copies: LedRegion[] = sources.map((r) => {
        const startMs = r.startMs + offset;
        return {
          ...r,
          id: crypto.randomUUID(),
          songId,
          // a copy is linked to the original (in its own song only; pasted into another,
          // or after its original was deleted, it is independent)
          parentId: r.songId === songId ? copyParent(r, store.ledRegions) : undefined,
          startMs,
          endMs: r.endMs + offset,
          effect: alignToBars(r.effect, startMs, store.beatTimesMs, store.barTimesMs[0])
        };
      });
      // each copy on a free layer, counting the copies placed before it
      const taken = { ...store.ledRegions };
      for (const copy of copies) {
        const layer = freeLayer(taken, copy);
        if (layer === null) {
          toast.error(
            `Every layer is taken there (${MAX_REGION_LAYER + 1} regions at once at most)`
          );
          return;
        }
        copy.layer = layer || undefined;
        taken[copy.id] = copy;
      }
      const added = copies.map((copy) => {
        store.setLedRegion(copy);
        api.ledUpsertRegion.mutate(copy).catch(logError);
        return addRegion(copy.id, copy.startMs / 1000, copy.endMs / 1000);
      });
      useWavesurferStore.getState().setSelection(
        added[0],
        added.map((r) => r.id)
      );
    };

    /** Deletes several regions at once; one undo step (and the toast's Undo) brings them back. */
    const deleteRegions = (ids: string[]) => {
      const store = useWavesurferStore.getState();
      setSelectedRegion(null);
      for (const region of regionsPlugin.getRegions()) {
        if (!ids.includes(region.id)) continue;
        region.remove();
        store.removeLedRegion(region.id);
        api.ledDeleteRegion.mutate({ id: region.id }).catch(logError);
      }
      promoteOrphans(ids);
      repack();
      toast(`${ids.length} regions deleted`, {
        duration: UNDO_TOAST_MS,
        action: { label: "Undo", onClick: () => !disposed && undo() }
      });
    };

    /** Move a region by whole beats (or bars) along the analysed grid, keeping its length. */
    const nudgeRegion = (region: Region, steps: number, bars: boolean) => {
      const times = gridTimes(bars);
      if (!times.length) return;
      const length = region.end - region.start;
      const index = Math.max(
        0,
        Math.min(times.length - 1, nearestIndex(times, region.start) + steps)
      );
      const start = Math.max(0, Math.min(times[index], ws.getDuration() - length));
      if (start === region.start) return;
      const before = { start: region.start, end: region.end };
      region.setOptions({ start, end: start + length });
      if (!persistRegion(region)) region.setOptions(before);
      else repack();
      settle(region);
    };

    // --- focus loop (L): the region fills the view and playback repeats it ---
    /** The region playback loops over (null: no loop). Its times are read live, so edits apply. */
    let loopId: string | null = null;

    /** Zoom so `region` fills the visible width (with a small margin), centred. */
    const focusRegion = (region: Region) => {
      const length = region.end - region.start;
      const width = ws.getWidth();
      const duration = ws.getDuration();
      if (!(length > 0) || !width || !duration) return;
      const px = Math.max(
        width / duration,
        Math.min(FOCUS_MAX_PX_PER_SEC, width / (length * (1 + 2 * FOCUS_MARGIN)))
      );
      ws.zoom(px);
      ws.setScroll(((region.start + region.end) / 2) * px - width / 2);
    };

    /** The range last told to the backend ("" = none), which sends the loop's start ahead. */
    let sentLoop = "";
    const sendLoop = (range: { startMs: number; endMs: number } | null) => {
      const key = range ? `${range.startMs}:${range.endMs}` : "";
      if (key === sentLoop) return;
      sentLoop = key;
      api.ledSetLoop.mutate({ range }).catch(logError);
    };

    const stopLoop = (notify = true) => {
      if (!loopId) return;
      loopId = null;
      useWavesurferStore.getState().setLoopRegionId(null);
      sendLoop(null);
      if (notify) toast("Loop off");
    };

    /** L: focus and loop the selected region; again (or on the looped one) stops the loop. */
    const toggleLoop = (region: Region | null) => {
      if (loopId && (!region || region.id === loopId)) return stopLoop();
      if (!region) return;
      loopId = region.id;
      useWavesurferStore.getState().setLoopRegionId(region.id);
      sendLoop({ startMs: region.start * 1000, endMs: region.end * 1000 });
      focusRegion(region);
      const t = ws.getCurrentTime();
      if (t < region.start || t >= region.end) ws.setTime(region.start);
      // DJ mode: rekordbox plays, this player only follows it
      if (!ws.isPlaying() && !useDjStore.getState().enabled) ws.play().catch(logError);
      const label = useWavesurferStore.getState().ledRegions[region.id]?.label ?? "region";
      toast(`Looping "${label}" (L to stop)`);
    };

    // stopped from outside the player (the loop band's badge clears the store)
    const unsubscribeLoop = useWavesurferStore.subscribe((state) => {
      if (state.loopRegionId === null && loopId) stopLoop();
    });

    /** The looped region's times in seconds, or null when it is gone (the loop ends). */
    const loopRange = () => {
      if (!loopId) return null;
      const data = useWavesurferStore.getState().ledRegions[loopId];
      if (!data) {
        stopLoop(false);
        return null;
      }
      // the region may have been moved or resized since
      sendLoop({ startMs: data.startMs, endMs: data.endMs });
      return { start: data.startMs / 1000, end: data.endMs / 1000 };
    };

    ws.on("timeupdate", (timeS) => {
      if (!ws.isPlaying() || useDjStore.getState().enabled) return;
      const range = loopRange();
      if (range && timeS >= range.end) ws.setTime(range.start);
    });
    // a region ending at the song's end: playback finishes before it reaches the end time
    ws.on("finish", () => {
      const range = loopRange();
      if (!range || useDjStore.getState().enabled) return;
      ws.setTime(range.start);
      ws.play().catch(logError);
    });
    // seeking outside the looped region (click elsewhere) ends the loop
    ws.on("seeking", (timeS) => {
      const range = loopRange();
      if (range && (timeS < range.start - 0.001 || timeS > range.end + 0.001)) stopLoop();
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      // Undo: Ctrl+Z / Cmd+Z. Redo: Ctrl+Y / Cmd+Y, or with Shift+Z. By key, not
      // physical position, so Z/Y follow the keyboard layout (QWERTZ).
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === "z" || key === "y") {
          e.preventDefault();
          if (key === "y" || e.shiftKey) redo();
          else undo();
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
          if (!useDjStore.getState().enabled) ws.playPause();
          break;
        case "Delete":
        case "Backspace":
          // not after a click on the stage: there Delete removes the selected strip
          if (selected && lastPointerArea() !== "stage") {
            const ids = useWavesurferStore.getState().selectedIds;
            if (ids.length > 1) deleteRegions(ids);
            else deleteRegion(selected);
          }
          break;
        case "Escape":
          stopLoop();
          setSelectedRegion(null);
          break;
        case "KeyL":
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          e.preventDefault();
          toggleLoop(selected);
          break;
        case "ArrowLeft":
        case "ArrowRight":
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
      /** Pointer time at grab minus the region start / end it was grabbed with. */
      grabStart: number;
      grabEnd: number;
      /** The region's data when the gesture began; curves are refitted from it while dragging. */
      data: LedRegion | undefined;
    }
    let gesture: Gesture | null = null;
    /** Shift bypasses snapping for fine placement. */
    let freeSnap = false;
    let pointerX = 0;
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
      const { region, side, length, bars, grabStart, grabEnd } = gesture;
      const duration = ws.getDuration();
      const pointerTime = timeAtX(pointerX);
      const snap = (t: number) => (freeSnap ? t : snapTime(t, bars));
      const minLength = freeSnap ? MIN_FREE_LENGTH_S : beatInterval * (bars ? 4 : 1);
      const before = settled.get(region) ?? { start: region.start, end: region.end };

      // regions may go over each other (the dropped one goes to a free layer, see persistRegion)
      let start = before.start;
      let end = before.end;
      if (!side) {
        start = Math.max(0, Math.min(snap(pointerTime - grabStart), duration - length));
        end = start + length;
      } else if (side === "start") {
        start = Math.max(0, Math.min(snap(pointerTime - grabStart), end - minLength));
      } else {
        end = Math.min(duration, Math.max(snap(pointerTime - grabEnd), start + minLength));
      }

      if (start === region.start && end === region.end) return;
      region.setOptions({ start, end });
      // Move the region's curves along while dragging (saved once on release).
      if (gesture.data) {
        const data = gesture.data;
        const next: LedRegion = { ...data, startMs: start * 1000, endMs: end * 1000 };
        if (data.automation) {
          const bpm = useWavesurferStore.getState().bpm;
          next.automation = fitAutomation(
            data.automation,
            data,
            next,
            bpm ? 60000 / bpm : undefined
          );
        }
        const store = useWavesurferStore.getState();
        next.effect = fitPeriod(next.effect, next.endMs - next.startMs, store.bpm);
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
    const edgeScroll = () => {
      edgeScrollFrame = 0;
      if (!gesture) return;
      const view = ws.getWrapper().parentElement?.getBoundingClientRect();
      if (view) {
        const intoLeft = view.left + EDGE_SCROLL_ZONE_PX - pointerX;
        const intoRight = pointerX - (view.right - EDGE_SCROLL_ZONE_PX);
        const depth = intoLeft > 0 ? -intoLeft : intoRight > 0 ? intoRight : 0;
        if (depth) {
          const step =
            Math.sign(depth) *
            Math.ceil(
              (Math.min(Math.abs(depth), EDGE_SCROLL_ZONE_PX) / EDGE_SCROLL_ZONE_PX) *
                EDGE_SCROLL_MAX_PX
            );
          const scroll = ws.getScroll();
          ws.setScroll(scroll + step);
          if (ws.getScroll() !== scroll) {
            setFollow(false);
            applyGesture();
          }
        }
      }
      edgeScrollFrame = requestAnimationFrame(edgeScroll);
    };

    // Playback follow-scroll would also move the song under a still cursor, so it is held off
    // while a gesture is active.
    const beginGesture = (next: Gesture) => {
      if (!gesture) holdAutoScroll(true);
      gesture = next;
      edgeScrollFrame ||= requestAnimationFrame(edgeScroll);
      selectRegion(next.region);
    };

    const endGesture = () => {
      if (gesture) holdAutoScroll(false);
      gesture = null;
      cancelAnimationFrame(edgeScrollFrame);
      edgeScrollFrame = 0;
    };

    const handlePointerDown = (e: PointerEvent) => {
      endGesture();
      freeSnap = e.shiftKey;
      pointerX = e.clientX;
      downTime = timeAtX(e.clientX);
    };
    const handlePointerMove = (e: PointerEvent) => {
      freeSnap = e.shiftKey;
      pointerX = e.clientX;
    };

    regionsPlugin.on("region-update", (region, side) => {
      if (gesture?.region !== region) {
        const before = settled.get(region) ?? { start: region.start, end: region.end };
        beginGesture({
          region,
          side,
          length: before.end - before.start,
          bars: isZoomedOut(),
          grabStart: downTime - before.start,
          grabEnd: downTime - before.end,
          data: useWavesurferStore.getState().ledRegions[region.id]
        });
      }
      applyGesture();
    });

    regionsPlugin.on("region-updated", (region) => {
      const original = gesture?.region === region ? gesture.data : undefined;
      if (gesture?.region === region) endGesture();
      const before = settled.get(region);
      if (before && before.start === region.start && before.end === region.end) return;
      // every layer taken where it was dropped: back to where it was
      if (!persistRegion(region) && before) {
        region.setOptions(before);
        if (original) useWavesurferStore.getState().setLedRegion(original);
      } else repack();
      settle(region);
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
      if (store.selectedRegion?.id === region.id && store.selectedIds.length <= 1) return;
      selectRegion(region);
    });

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("pointermove", handlePointerMove, true);
    window.addEventListener("pointerup", endGesture, true);
    window.addEventListener("pointercancel", endGesture, true);

    let disposed = false;

    /**
     * Take the regions as saved now and label them again: loading a device's catalog
     * moves regions to their effect's number in it (effect-names.ts).
     */
    const takeSavedRegions = () =>
      api.ledListRegions
        .query({ songId })
        .then((fresh) => {
          if (disposed) return;
          for (const data of fresh) useWavesurferStore.getState().setLedRegion(data);
          const { ledRegions } = useWavesurferStore.getState();
          for (const region of regionsPlugin.getRegions())
            labelRegion(region, ledRegions[region.id]);
        })
        .catch(logError);
    // a strip came back with another effect list (new firmware): its regions may have moved
    const stopCatalogWatch = window.electron.onWledCatalog?.(() => takeSavedRegions());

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
      settle(region);
      labelRegion(region, useWavesurferStore.getState().ledRegions[id]);
      // the link group under the pointer gets outlined
      region.element?.addEventListener("mouseenter", () => showGroupOf(region.id));
      region.element?.addEventListener("mouseleave", () => showGroupOf(null));
      refreshLinks();
      layoutRows();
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
          // effect names need the devices' catalogs: label again once they are loaded
          for (const deviceId of new Set(stored.map((r) => r.deviceId).filter(Boolean))) {
            queryClient
              .fetchQuery(trpc.wledGetCatalog.queryOptions({ deviceId }, { staleTime: Infinity }))
              .then(takeSavedRegions)
              .catch(logError);
          }
          // undo history starts with the song as loaded
          // regions saved on an upper lane without overlapping anything move down
          repack();
          resetHistory();
        })
        .catch(logError);
    });

    // --- DJ mode: this player shows rekordbox deck 1, muted, its cursor at the deck's position ---
    let followFrame = 0;
    const followDeck = () => {
      followFrame = requestAnimationFrame(followDeck);
      const deck = useDjStore.getState().decks?.decks[0];
      const t = deckTimeMs(0);
      // until App has switched to the deck's song, the position belongs to another song
      if (!deck || deck.songId !== songId || t === null || !ws.getDuration()) return;
      // the deck counts on rekordbox's time line; the waveform is the decoded audio's,
      // which runs the MP3 encoder delay earlier (like the beat grid drawn on it)
      const s = Math.max(0, Math.min(ws.getDuration(), (t - encoderDelayMs) / 1000));
      if (Math.abs(ws.getCurrentTime() - s) > 0.002) ws.setTime(s);
    };
    const applyDjMode = (on: boolean) => {
      cancelAnimationFrame(followFrame);
      followFrame = 0;
      ws.setMuted(on);
      if (on) {
        ws.pause();
        followFrame = requestAnimationFrame(followDeck);
      }
    };
    applyDjMode(useDjStore.getState().enabled);
    const unsubscribeDj = useDjStore.subscribe((state, prev) => {
      if (state.enabled !== prev.enabled) applyDjMode(state.enabled);
    });

    // Undo / redo of regions: save the step and bring the waveform's regions in line.
    setHistoryApplier((from, to) => {
      const changed = Object.values(to).filter((r) => from[r.id] !== r);
      for (const r of changed) api.ledUpsertRegion.mutate(r).catch(logError);
      // An edit's debounced save (editor, curve lanes) may still be pending and would
      // overwrite the undone state: save it again once those have fired.
      setTimeout(() => {
        const now = useWavesurferStore.getState().ledRegions;
        for (const r of changed) if (now[r.id] === r) api.ledUpsertRegion.mutate(r).catch(logError);
      }, HISTORY_RESAVE_MS);
      for (const id of Object.keys(from)) {
        if (!to[id]) api.ledDeleteRegion.mutate({ id }).catch(logError);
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
      // the track a new region plays on (persistRegion's defaults)
      const track = {
        deviceId:
          queryClient.getQueryData(trpc.wledListDevices.queryKey())?.[0]?.id ?? defaultDeviceId,
        segId: 0,
        allStrips: true
      };
      const lane = laneAtY(relativeY, laneCount(ledRegions));
      const layer = layerForNewRegion(ledRegions, lane, time * 1000, track);
      if (layer === null) {
        toast.error(`Every layer is taken there (${MAX_REGION_LAYER + 1} regions at once at most)`);
        return;
      }
      const gap = gapOnLayer(ledRegions, layer, time * 1000, track, duration * 1000);
      const prevEnd = gap.fromMs / 1000;
      const nextStart = gap.toMs / 1000;

      const start = Math.max(prevEnd, snapTime(time, false));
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
      stopCatalogWatch?.();
      unsubscribeLoop();
      stopLoop(false);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointermove", handlePointerMove, true);
      window.removeEventListener("pointerup", endGesture, true);
      window.removeEventListener("pointercancel", endGesture, true);
      endGesture();
      containerRef.current?.removeEventListener("wheel", handleWheel);
      unsubscribeSelection();
      unsubscribeLabels();
      unsubscribeMinimapStructure();
      minimapResize.disconnect();
      stopHistory();
      setHistoryApplier(null);
      unsubscribeDj();
      cancelAnimationFrame(followFrame);
      unsubscribeTheme();
      api.ledStop.mutate().catch(logError);
      destroy();
      audio.destroy();
    };
  }, [song.data]);

  if (song.isLoading) return <WaveformSkeleton label="Reading the song…" />;

  if (song.isError) {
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
