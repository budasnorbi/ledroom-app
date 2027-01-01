import { FC, useState } from "react";

/** The height of the upper part (songs, stage), per user in this browser profile. */
const KEY = "ledroom.upperHeight";
const MIN = 200;
/** The timeline below keeps at least this much (px). */
export const MIN_TIMELINE_HEIGHT = 400;
/** Thickness of the splitter bar itself (px, `h-2`). */
export const SPLITTER_SIZE = 8;
/** Arrow keys on the focused splitter resize by this much (px); with Shift, four times. */
const KEY_STEP = 16;

/** Its height until the user drags the bar: a small window gives the timeline more. */
export const defaultStageHeight = (): number =>
  Math.min(520, Math.max(MIN, Math.round(window.innerHeight * 0.42)));

const readHeight = (): number => {
  try {
    const stored = Number(localStorage.getItem(KEY));
    return stored >= MIN ? stored : defaultStageHeight();
  } catch {
    return defaultStageHeight();
  }
};

export function useStageHeight() {
  const [height, setHeight] = useState(readHeight);
  const save = (h: number) => {
    setHeight(h);
    try {
      localStorage.setItem(KEY, String(h));
    } catch {
      // not kept: the height still applies until the app restarts
    }
  };
  return [height, setHeight, save] as const;
}

/**
 * Drag bar between the stage and the timeline under it: dragging down makes the stage
 * taller. `total` is the height both share; a double-click goes back to the default.
 */
export const LayoutSplitter: FC<{
  size: number;
  total: () => number;
  onResize: (s: number) => void;
  onDone: (s: number) => void;
}> = ({ size, total, onResize, onDone }) => {
  const max = () => Math.max(MIN, total() - MIN_TIMELINE_HEIGHT);
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the stage"
      aria-valuenow={size}
      aria-valuemin={MIN}
      tabIndex={0}
      title="Drag to resize (or focus it and use the up / down arrows). Double-click: default height"
      className="mx-auto h-2 w-full shrink-0 cursor-row-resize touch-none outline-none rounded-full border-y-2 border-transparent bg-clip-padding transition-colors hover:bg-accent focus-visible:bg-ring"
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home") return;
        e.preventDefault();
        const step = (e.shiftKey ? 4 : 1) * KEY_STEP * (e.key === "ArrowDown" ? 1 : -1);
        onDone(
          e.key === "Home"
            ? Math.min(max(), defaultStageHeight())
            : Math.max(MIN, Math.min(max(), Math.min(size, max()) + step))
        );
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const start = e.clientY;
        const limit = max();
        const from = Math.min(size, limit); // as shown: a bigger saved size doesn't fit this window
        let next = size;
        const move = (ev: PointerEvent) => {
          next = Math.round(Math.max(MIN, Math.min(limit, from + ev.clientY - start)));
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
      onDoubleClick={() => onDone(defaultStageHeight())}
    />
  );
};
