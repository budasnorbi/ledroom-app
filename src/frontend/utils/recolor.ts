import type { Region as LedRegion, Rgb } from "@backend/nest/features/led/led.types";
import { hueOf } from "./song-palette";

/** Colors less saturated than this are black, white or grey: not one of the song's two colors. */
const MIN_SAT = 0.15;

const key = (c: readonly number[]) => c.join(",");

/**
 * The show's two colors: the colors its regions use most (black, white and greys
 * left out), main first. Null when the show has no colored regions; a show with
 * one color gives it twice.
 */
export function showColors(regions: LedRegion[]): [Rgb, Rgb] | null {
  const count = new Map<string, { color: Rgb; n: number }>();
  for (const r of regions)
    for (const c of r.effect.col) {
      const color = [c[0], c[1], c[2]] as Rgb;
      if (hueOf(color).s < MIN_SAT || !Math.max(...color)) continue;
      const entry = count.get(key(color)) ?? { color, n: 0 };
      entry.n++;
      count.set(key(color), entry);
    }
  const top = [...count.values()].sort((a, b) => b.n - a.n);
  if (!top.length) return null;
  return [top[0].color, (top[1] ?? top[0]).color];
}

/**
 * The regions with the show's colors swapped: every color slot holding `from`'s
 * main gets `to`'s main, the accent likewise; other colors (black, white, a
 * region colored by hand) stay. Unchanged regions keep their object.
 */
export function recolorRegions(
  regions: Record<string, LedRegion>,
  from: [Rgb, Rgb],
  to: [Rgb, Rgb]
): Record<string, LedRegion> {
  const swap = new Map([
    [key(from[1]), to[1]],
    [key(from[0]), to[0]]
  ]);
  return Object.fromEntries(
    Object.entries(regions).map(([id, r]) => {
      const col = r.effect.col.map((c) => swap.get(key(c)) ?? c) as LedRegion["effect"]["col"];
      const changed = col.some((c, i) => c !== r.effect.col[i]);
      return [id, changed ? { ...r, effect: { ...r.effect, col } } : r];
    })
  );
}
