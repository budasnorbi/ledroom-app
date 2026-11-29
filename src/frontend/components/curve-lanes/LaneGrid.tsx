import { isColorParam } from "@backend/nest/features/led/automation";
import type { AutomationParam } from "@backend/nest/features/led/led.types";
import { FC } from "react";
import { PAD_Y, snapStep } from "./lane-params";

/** Grid lines closer than this (px) are thinned out. */
const MIN_GRID_SPACING_PX = 6;

/**
 * Lane grid: vertical lines on quarter beats (faint), beats and bar starts (strong)
 * and horizontal lines on the values points snap to (beat lengths on the period
 * lane, multiples of the snap step elsewhere), thinned out where they would get too dense.
 */
export const LaneGrid: FC<{
  param: AutomationParam;
  subXs: number[];
  beatXs: number[];
  barXs: number[];
  x0: number;
  x1: number;
  toY: (v: number) => number;
  range: { min: number; max: number };
  height: number;
}> = ({ param, subXs, beatXs, barXs, x0, x1, toY, range, height }) => {
  if (x1 <= x0) return null;
  // vertical: quarter beats and beats only when they are far enough apart, bars always
  const spacing = (xs: number[]) => (xs.length > 1 ? xs[1] - xs[0] : Infinity);
  const showBeats = spacing(beatXs) >= MIN_GRID_SPACING_PX;
  const showSubs = spacing(subXs) >= MIN_GRID_SPACING_PX;

  // horizontal: snap values, coarsened (×2, ×5, ×10 …) until lines are far enough apart
  const values: number[] = [];
  if (param === "period") {
    for (let v = range.min; v <= range.max; v++) values.push(v);
  } else if (!isColorParam(param)) {
    const base = snapStep(param, false);
    const pxPerUnit = (height - 2 * PAD_Y) / (range.max - range.min);
    const step =
      [1, 2, 5, 10, 20, 50]
        .map((m) => m * base)
        .find((s) => s * pxPerUnit >= MIN_GRID_SPACING_PX) ?? range.max - range.min;
    for (let v = range.min; v <= range.max; v += step) values.push(v);
  }

  return (
    <g pointerEvents="none">
      {values.map((v) => (
        <line
          key={`h${v}`}
          x1={x0}
          x2={x1}
          y1={toY(v)}
          y2={toY(v)}
          className="stroke-foreground/10"
          strokeWidth={1}
        />
      ))}
      {showSubs &&
        subXs.map((x) => (
          <line key={`s${x}`} x1={x} x2={x} y1={0} y2={height} className="stroke-foreground/5" />
        ))}
      {showBeats &&
        beatXs.map((x) => (
          <line key={`b${x}`} x1={x} x2={x} y1={0} y2={height} className="stroke-foreground/10" />
        ))}
      {barXs.map((x) => (
        <line key={`r${x}`} x1={x} x2={x} y1={0} y2={height} className="stroke-foreground/25" />
      ))}
    </g>
  );
};

/** Value bubble next to a point; flips to stay inside the lane. */
export const ValueLabel: FC<{
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}> = ({ x, y, width, height, text }) => {
  const w = text.length * 6.5 + 10;
  const h = 16;
  const left = x + 8 + w > width ? x - 8 - w : x + 8;
  const top = Math.max(1, Math.min(height - h - 1, y - h - 4));
  return (
    <g pointerEvents="none">
      <rect x={left} y={top} width={w} height={h} rx={4} className="fill-foreground" />
      <text
        x={left + w / 2}
        y={top + h / 2}
        textAnchor="middle"
        dominantBaseline="central"
        className="fill-background text-[11px] font-medium"
      >
        {text}
      </text>
    </g>
  );
};
