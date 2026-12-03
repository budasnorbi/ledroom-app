import type WaveSurfer from "wavesurfer.js";
import type Minimap from "wavesurfer.js/dist/plugins/minimap.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import type { readThemeColors } from "../../utils/theme";
import { MARK_COLOR_TOKEN } from "../SectionMarks";

/** Height (px) of the minimap's top row showing the hand-marked sections (marking mode). */
const MARKS_ROW_PX = 8;
/** Opacity of the structure bars in the minimap: drops and builds stand out, calm parts recede. */
const STRUCTURE_ALPHA = { calm: 0.25, build: 0.55, drop: 0.5 };

type Theme = ReturnType<typeof readThemeColors>;

/**
 * The minimap below the waveform: its visible-window overlay can be dragged to
 * scroll, and instead of a waveform it shows the song's detected structure
 * (song-structure.ts) and, in marking mode, the hand-marked sections.
 */
export function setupMinimap(
  ws: WaveSurfer,
  plugin: Minimap,
  theme: Theme,
  follow: { setFollow: (on: boolean) => void; holdAutoScroll: (on: boolean) => void }
) {
  // --- drag the visible-window overlay to scroll ---
  // The plugin only seeks on click; its overlay ignores the pointer. Dragging inside the
  // overlay moves the view keeping the grab point; pressing outside centres the view there
  // and keeps dragging. A plain click still seeks, a drag never does.
  const minimap = plugin as unknown as {
    minimapWrapper: HTMLElement;
    overlay: HTMLElement;
    options: Record<string, unknown>;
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
    follow.holdAutoScroll(true);
    minimap.minimapWrapper.setPointerCapture(e.pointerId);
    minimap.minimapWrapper.style.cursor = "grabbing";
  };

  const handleMinimapMove = (e: PointerEvent) => {
    const { at, size, total } = minimapMetrics(e.clientX);
    if (!minimapDrag) {
      minimap.minimapWrapper.style.cursor = size < 1 && overOverlay(e.clientX) ? "grab" : "pointer";
      return;
    }
    if (e.pointerId !== minimapDrag.pointerId) return;
    if (!minimapDrag.moved) follow.setFollow(false);
    minimapDrag.moved = true;
    ws.setScroll(Math.max(0, Math.min(1 - size, at - minimapDrag.grab)) * total);
  };

  const handleMinimapUp = (e: PointerEvent) => {
    if (!minimapDrag || e.pointerId !== minimapDrag.pointerId || minimapDrag.released) return;
    minimapDrag.released = true;
    follow.holdAutoScroll(false);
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

  // --- the detected structure ---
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
  const draw = () => {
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
  ws.on("ready", draw);
  const resize = new ResizeObserver(draw);
  resize.observe(minimap.minimapWrapper);

  const unsubscribe = useWavesurferStore.subscribe((state, prev) => {
    if (state.songEnergy !== prev.songEnergy || state.sectionMarks !== prev.sectionMarks) draw();
  });

  /** Recolor for a new theme. */
  const applyTheme = (next: Theme) => {
    draw();
    Object.assign(minimap.options, { overlayColor: next.minimapOverlay });
    minimap.overlay.style.backgroundColor = next.minimapOverlay;
    minimap.overlay.style.borderColor = next.minimapOverlayBorder;
  };

  return {
    applyTheme,
    dispose: () => {
      unsubscribe();
      resize.disconnect();
    }
  };
}
