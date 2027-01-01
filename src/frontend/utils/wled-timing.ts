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

/** Beats as short text: 12, 1.5, 0.33 … */
export const beatsText = (beats: number) =>
  `${Number(beats.toFixed(beats >= 10 ? 1 : 2))} beat${beats === 1 ? "" : "s"}`;

/** Text for a period: its named length, or the beat count. */
export const periodText = (beats: number) =>
  STRAIGHT_PERIODS.find((o) => Math.abs(o.beats - beats) < 1e-6)?.label ?? beatsText(beats);
