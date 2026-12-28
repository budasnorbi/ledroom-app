import { FC } from "react";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { useTimelineView } from "../utils/timeline-view";

/** Bar numbers closer than this (px) are thinned out: every 2nd, 4th, 8th … bar. */
const MIN_SPACING_PX = 44;

/** Bar numbers over the waveform; they follow its zoom and scroll. */
export const BarRuler: FC = () => {
  const bars = useWavesurferStore((s) => s.barTimesMs);
  const view = useTimelineView();
  const barPx = view && bars.length > 1 ? (bars[1] - bars[0]) * view.pxPerMs : 0;
  let step = 1;
  while (barPx > 0 && barPx * step < MIN_SPACING_PX) step *= 2;
  return (
    <div
      aria-hidden
      className="relative h-5 overflow-hidden text-[11px] leading-5 tabular-nums text-muted-foreground"
    >
      {view &&
        barPx > 0 &&
        bars.map((ms, i) => {
          const x = view.toX(ms);
          if (i % step || x < -MIN_SPACING_PX || x > view.width) return null;
          return (
            <span
              key={i}
              className="absolute pl-1 border-l border-muted-foreground/40"
              style={{ left: x }}
            >
              {i + 1}
            </span>
          );
        })}
    </div>
  );
};
