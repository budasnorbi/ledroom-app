export {
  DEFAULT_CLOCK_PERIOD,
  defaultClockPeriod,
  isClockEffect
} from "@backend/nest/features/led/effect-catalog";

/** A period choice: cycle length in beats and how it reads (4 beats = 1 bar). */
export interface PeriodOption {
  beats: number;
  label: string;
}

/** Straight note lengths, long to short. */
export const STRAIGHT_PERIODS: PeriodOption[] = [
  { beats: 32, label: "8 bars" },
  { beats: 16, label: "4 bars" },
  { beats: 8, label: "2 bars" },
  { beats: 4, label: "1 bar" },
  { beats: 2, label: "1/2 bar" },
  { beats: 1, label: "1 beat" },
  { beats: 1 / 2, label: "1/2 beat" },
  { beats: 1 / 4, label: "1/4 beat" },
  { beats: 1 / 8, label: "1/8 beat" },
  { beats: 1 / 16, label: "1/16 beat" },
  { beats: 1 / 32, label: "1/32 beat" }
];

/**
 * Period curves over a region, from its current period (`from`, log2 beats as on
 * the period lane): points at a share `at` (0..1) of the region, `v` in log2
 * beats (-1 = twice as fast). The period lane is a staircase: each value holds
 * until the next point, so the speed doubles or halves in steps, like a snare
 * roll, and stays on the beat.
 */
export interface PeriodShape {
  id: string;
  label: string;
  points: (from: number) => { at: number; v: number; bend: number }[];
}

/**
 * Steps from `from` to `to` (log2 beats), one per doubling. `roll`: each step
 * half as long as the one before (8 bars, 4, 2, 1 …), else every step the same.
 */
function staircase(from: number, to: number, roll: boolean) {
  const dir = to < from ? -1 : 1;
  const values: number[] = [];
  for (let v = from; dir * v <= dir * to; v += dir) values.push(v);
  if (values.length === 1) return [{ at: 0, v: from, bend: 0 }];
  let at = 0;
  return values.map((v, i) => {
    const point = { at, v, bend: 0 };
    at += roll
      ? i < values.length - 2
        ? Math.pow(2, -(i + 1))
        : Math.pow(2, -(values.length - 1))
      : 1 / values.length;
    return point;
  });
}

export const PERIOD_SHAPES: PeriodShape[] = [
  {
    id: "riser",
    label: "Riser (doubling to 1/16 beat)",
    points: (from) => staircase(from, -4, true)
  },
  {
    id: "up4",
    label: "Speed up ×4",
    points: (from) => staircase(from, from - 2, true)
  },
  {
    id: "down4",
    label: "Slow down ×4",
    points: (from) => staircase(from, from + 2, false)
  },
  {
    id: "upBack",
    label: "Speed up and back",
    points: (from) => [
      ...staircase(from, from - 2, false).map((p) => ({ ...p, at: (p.at * 3) / 4 })),
      { at: 3 / 4, v: from, bend: 0 }
    ]
  },
  {
    id: "downBack",
    label: "Slow down and back",
    points: (from) => [
      ...staircase(from, from + 2, false).map((p) => ({ ...p, at: (p.at * 3) / 4 })),
      { at: 3 / 4, v: from, bend: 0 }
    ]
  }
];

/** Divisions of the region for "fit to region" periods: one cycle per 1/n of the region. */
export const REGION_FITS = [1, 2, 3, 4, 8, 16];

/** A region fit as text: "Whole region", "Region ÷ 2" … */
export const fitLabel = (n: number) => (n === 1 ? "Whole region" : `Region ÷ ${n}`);

/** Beats as short text: 12, 1.5, 0.33 … */
export const beatsText = (beats: number) =>
  `${Number(beats.toFixed(beats >= 10 ? 1 : 2))} beat${beats === 1 ? "" : "s"}`;

/** Text for a period: its named length, or the beat count. */
export const periodText = (beats: number) =>
  STRAIGHT_PERIODS.find((o) => Math.abs(o.beats - beats) < 1e-6)?.label ?? beatsText(beats);
