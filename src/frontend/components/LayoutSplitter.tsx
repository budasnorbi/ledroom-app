import { FC, useState } from "react";

/** Stage panel height, kept per user in this browser profile. */
const STAGE_HEIGHT_KEY = "ledroom.stageHeight";
export const DEFAULT_STAGE_HEIGHT = 416;
const MIN_STAGE_HEIGHT = 120;
/** The timeline above keeps at least this much (px). */
export const MIN_TIMELINE_HEIGHT = 160;
/** Height of the splitter bar itself (px, `h-3`). */
export const SPLITTER_HEIGHT = 12;
/** Arrow keys on the focused splitter resize by this much (px); with Shift, four times. */
const KEY_STEP = 16;

const readStageHeight = (): number => {
  try {
    const stored = Number(localStorage.getItem(STAGE_HEIGHT_KEY));
    return stored >= MIN_STAGE_HEIGHT ? stored : DEFAULT_STAGE_HEIGHT;
  } catch {
    return DEFAULT_STAGE_HEIGHT;
  }
};

/** The stage panel's height, changed with the splitter above it. */
export function useStageHeight() {
  const [height, setHeight] = useState(readStageHeight);
  const save = (h: number) => {
    setHeight(h);
    try {
      localStorage.setItem(STAGE_HEIGHT_KEY, String(h));
    } catch {
      // not kept: the height still applies until the app restarts
    }
  };
  return [height, setHeight, save] as const;
}

/**
 * Drag bar between the timeline and the stage: dragging up makes the stage taller.
 * `total` is the height both share; a double-click goes back to the default.
 */
export const LayoutSplitter: FC<{
  height: number;
  total: () => number;
  onResize: (h: number) => void;
  onDone: (h: number) => void;
}> = ({ height, total, onResize, onDone }) => (
  <div
    role="separator"
    aria-orientation="horizontal"
    aria-label="Resize the stage"
    aria-valuenow={height}
    aria-valuemin={MIN_STAGE_HEIGHT}
    tabIndex={0}
    title="Drag to resize (or focus it and use the up / down arrows) · double-click: default height"
    className="group flex items-center justify-center h-3 cursor-row-resize shrink-0 touch-none outline-none"
    onKeyDown={(e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown" && e.key !== "Home") return;
      e.preventDefault();
      const max = Math.max(MIN_STAGE_HEIGHT, total() - MIN_TIMELINE_HEIGHT);
      const step = (e.shiftKey ? 4 : 1) * KEY_STEP * (e.key === "ArrowUp" ? 1 : -1);
      onDone(
        e.key === "Home"
          ? Math.min(max, DEFAULT_STAGE_HEIGHT)
          : Math.max(MIN_STAGE_HEIGHT, Math.min(max, height + step))
      );
    }}
    onPointerDown={(e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      const startY = e.clientY;
      const max = Math.max(MIN_STAGE_HEIGHT, total() - MIN_TIMELINE_HEIGHT);
      let next = height;
      const move = (ev: PointerEvent) => {
        next = Math.round(Math.max(MIN_STAGE_HEIGHT, Math.min(max, height + startY - ev.clientY)));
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
    onDoubleClick={() => onDone(DEFAULT_STAGE_HEIGHT)}
  >
    <span className="w-12 h-1 rounded-full bg-border group-hover:bg-primary/60 group-focus-visible:bg-primary" />
  </div>
);
