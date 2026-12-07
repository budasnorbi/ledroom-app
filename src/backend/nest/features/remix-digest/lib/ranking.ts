import { DAY_MS } from "./candidate";

export function ageInDays(uploadedAt: Date, now: Date): number {
  return Math.max(0, (now.getTime() - uploadedAt.getTime()) / DAY_MS);
}

/** Average plays per day since upload (a day old at least). */
export function playsPerDay(plays: number, uploadedAt: Date, now: Date): number {
  return plays / Math.max(1, ageInDays(uploadedAt, now));
}

export function tasteMultiplier(weightSum: number, step: number): number {
  return Math.min(3, Math.max(0.2, 1 + step * weightSum));
}

/** Feed score: log plays/day, scaled by taste. */
export const score = (ppd: number, mult: number) => Math.log10(1 + ppd) * mult;
