import { LucideRepeat, LucideX } from "lucide-react";
import { type FC, useLayoutEffect, useRef, useState } from "react";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { loopSpan } from "../utils/show-review";
import { useTimelineView } from "../utils/timeline-view";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The focus loop (L key) on the waveform: its range shaded, with a badge that stops
 * it. Sits over the player in a positioned box; follows zoom and scroll.
 */
export const LoopBand: FC = () => {
  const loopRegionId = useWavesurferStore((s) => s.loopRegionId);
  const region = useWavesurferStore((s) => (s.loopRegionId ? s.ledRegions[s.loopRegionId] : null));
  const bars = useWavesurferStore((s) => (s.reviewing ? s.barTimesMs : null));
  const view = useTimelineView();
  const ref = useRef<HTMLDivElement>(null);
  /** The waveform's visible area, relative to the box this band is positioned in. */
  const [area, setArea] = useState<Box | null>(null);

  useLayoutEffect(() => {
    const waveform = view?.ws.getWrapper().parentElement;
    const host = ref.current?.offsetParent;
    if (!waveform || !host) return setArea(null);
    const w = waveform.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    const next = { left: w.left - h.left, top: w.top - h.top, width: w.width, height: w.height };
    setArea((prev) =>
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next
    );
  });

  if (!loopRegionId || !region || !view) return <div ref={ref} className="hidden" />;
  const span = loopSpan(region, bars ?? []);
  const x0 = view.toX(span.startMs);
  const x1 = view.toX(span.endMs);
  // clipped to the visible waveform
  const left = Math.max(0, x0);
  const right = Math.min(view.width, x1);
  const stop = () => useWavesurferStore.getState().setLoopRegionId(null);

  return (
    <div
      ref={ref}
      className="absolute pointer-events-none overflow-hidden z-10"
      // hidden (not display: none, which has no offsetParent to measure against) until placed
      style={area ?? { visibility: "hidden" }}
    >
      {right > left && (
        <div
          className="absolute inset-y-0 bg-primary/10 border-primary/70 border-dashed"
          style={{
            left,
            width: right - left,
            borderLeftWidth: x0 >= 0 ? 2 : 0,
            borderRightWidth: x1 <= view.width ? 2 : 0
          }}
        >
          <button
            type="button"
            onClick={stop}
            title="Stop the loop (L / Esc)"
            className="pointer-events-auto absolute bottom-1 left-1 inline-flex items-center gap-1 rounded bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground shadow cursor-pointer hover:opacity-90"
          >
            <LucideRepeat className="size-3" />
            LOOP
            <LucideX className="size-3 opacity-80" />
          </button>
        </div>
      )}
    </div>
  );
};
