import { FC, useEffect, useState } from "react";

/**
 * Where the stage panel sits: under the timeline ("stacked", narrow windows) or in a
 * column on its right ("columns"). Each keeps its own size, per user in this browser profile.
 */
export type StageLayout = "stacked" | "columns";

const LAYOUTS = {
  // stage height; the timeline above keeps at least `minTimeline` px
  stacked: { key: "ledroom.stageHeight", min: 120, minTimeline: 360 },
  // stage width; the timeline on the left keeps at least `minTimeline` px
  columns: { key: "ledroom.stageWidth", min: 320, minTimeline: 560 }
} as const;

/** The stage's size until the user drags the bar: in a small window the timeline gets more of it. */
export const defaultStageSize = (layout: StageLayout): number =>
  layout === "columns"
    ? Math.min(880, Math.round(window.innerWidth * 0.46))
    : Math.min(416, Math.max(200, window.innerHeight - 664));

export const MIN_TIMELINE_HEIGHT = LAYOUTS.stacked.minTimeline;
export const MIN_TIMELINE_WIDTH = LAYOUTS.columns.minTimeline;
/** Thickness of the splitter bar itself (px, `h-3` / `w-3`). */
export const SPLITTER_SIZE = 12;
/** From this window width the stage moves into a column beside the timeline. */
export const COLUMNS_QUERY = "(min-width: 1400px)";
/** Arrow keys on the focused splitter resize by this much (px); with Shift, four times. */
const KEY_STEP = 16;

const readStageSize = (layout: StageLayout): number => {
  const { key, min } = LAYOUTS[layout];
  const initial = defaultStageSize(layout);
  try {
    const stored = Number(localStorage.getItem(key));
    return stored >= min ? stored : initial;
  } catch {
    return initial;
  }
};

/** The stage panel's size in one layout (height when stacked, width in columns). */
export function useStageSize(layout: StageLayout) {
  const [size, setSize] = useState(() => readStageSize(layout));
  const save = (s: number) => {
    setSize(s);
    try {
      localStorage.setItem(LAYOUTS[layout].key, String(s));
    } catch {
      // not kept: the size still applies until the app restarts
    }
  };
  return [size, setSize, save] as const;
}

/** Whether a CSS media query matches, following window resizes. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/**
 * Drag bar between the timeline and the stage. Stacked, dragging up makes the stage
 * taller; in columns, dragging left makes it wider. `total` is the length both share;
 * a double-click goes back to the default.
 */
export const LayoutSplitter: FC<{
  layout?: StageLayout;
  size: number;
  total: () => number;
  onResize: (s: number) => void;
  onDone: (s: number) => void;
}> = ({ layout = "stacked", size, total, onResize, onDone }) => {
  const { min, minTimeline } = LAYOUTS[layout];
  const columns = layout === "columns";
  const grow = columns ? "ArrowLeft" : "ArrowUp";
  const shrink = columns ? "ArrowRight" : "ArrowDown";
  return (
    <div
      role="separator"
      // the bar's own orientation: a vertical bar splits columns
      aria-orientation={columns ? "vertical" : "horizontal"}
      aria-label="Resize the stage"
      aria-valuenow={size}
      aria-valuemin={min}
      tabIndex={0}
      title={
        columns
          ? "Drag to resize (or focus it and use the left / right arrows) · double-click: default width"
          : "Drag to resize (or focus it and use the up / down arrows) · double-click: default height"
      }
      className={
        "group flex items-center justify-center shrink-0 touch-none outline-none " +
        (columns ? "w-3 cursor-col-resize" : "h-3 cursor-row-resize")
      }
      onKeyDown={(e) => {
        if (e.key !== grow && e.key !== shrink && e.key !== "Home") return;
        e.preventDefault();
        const max = Math.max(min, total() - minTimeline);
        const step = (e.shiftKey ? 4 : 1) * KEY_STEP * (e.key === grow ? 1 : -1);
        onDone(
          e.key === "Home"
            ? Math.min(max, defaultStageSize(layout))
            : Math.max(min, Math.min(max, Math.min(size, max) + step))
        );
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const start = columns ? e.clientX : e.clientY;
        const max = Math.max(min, total() - minTimeline);
        const from = Math.min(size, max); // as shown: a bigger saved size doesn't fit this window
        let next = size;
        const move = (ev: PointerEvent) => {
          const delta = start - (columns ? ev.clientX : ev.clientY);
          next = Math.round(Math.max(min, Math.min(max, from + delta)));
          onResize(next);
        };
        const up = () => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
          onDone(next);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      }}
      onDoubleClick={() => onDone(defaultStageSize(layout))}
    >
      <span
        className={
          "rounded-full bg-border group-hover:bg-primary/60 group-focus-visible:bg-primary " +
          (columns ? "w-1 h-12" : "w-12 h-1")
        }
      />
    </div>
  );
};
