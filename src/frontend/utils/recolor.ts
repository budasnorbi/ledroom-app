import type { Region as LedRegion, Rgb } from "@backend/nest/features/led/led.types";
import { COLOR_PARAMS } from "@backend/nest/features/led/automation";
import { hueGap, hueOf } from "@backend/nest/features/led/song-palette";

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
      if (isNeutral(color)) continue;
      const entry = count.get(key(color)) ?? { color, n: 0 };
      entry.n++;
      count.set(key(color), entry);
    }
  const top = [...count.values()].sort((a, b) => b.n - a.n);
  if (!top.length) return null;
  return [top[0].color, (top[1] ?? top[0]).color];
}

export const isNeutral = (c: Rgb) => hueOf(c).s < MIN_SAT || !Math.max(...c);

/** Color curves with the colors swapped (same object when nothing changed). */
function recolorCurves(
  automation: LedRegion["automation"],
  swap: Map<string, Rgb>
): LedRegion["automation"] {
  let out = automation;
  for (const param of COLOR_PARAMS) {
    const keys = automation?.[param];
    if (!keys?.some((k) => Array.isArray(k.v) && swap.has(key(k.v)))) continue;
    out = {
      ...out,
      [param]: keys.map((k) => (Array.isArray(k.v) ? { ...k, v: swap.get(key(k.v)) ?? k.v } : k))
    };
  }
  return out;
}

/** Every color in the regions' color slots and color curves, once each. */
export function usedColors(regions: LedRegion[]): Rgb[] {
  const all = regions.flatMap((r): Rgb[] => [
    ...r.effect.col,
    ...COLOR_PARAMS.flatMap((p) =>
      (r.automation?.[p] ?? []).flatMap((k) => (Array.isArray(k.v) ? [k.v] : []))
    )
  ]);
  return [...new Map(all.map((c) => [key(c), c])).values()];
}

/** Whether the show has every one of these colors. */
export const usesColors = (regions: LedRegion[], colors: readonly Rgb[]): boolean => {
  const shown = new Set(regions.flatMap((r) => r.effect.col.map(key)));
  return colors.every((c) => shown.has(key(c)));
};

/**
 * The regions with the show's colors swapped: every color slot holding `from`'s
 * main gets `to`'s main, the accent likewise; other colors (black, white, a
 * region colored by hand) stay, also when `from` has a black or white: which ones
 * were the show's own whites can't be told. Unchanged regions keep their object.
 */
export function recolorRegions(
  regions: Record<string, LedRegion>,
  from: [Rgb, Rgb],
  to: [Rgb, Rgb]
): Record<string, LedRegion> {
  const swap = new Map(
    ([1, 0] as const).filter((i) => !isNeutral(from[i])).map((i) => [key(from[i]), to[i]])
  );
  return Object.fromEntries(
    Object.entries(regions).map(([id, r]) => {
      const col = r.effect.col.map((c) => swap.get(key(c)) ?? c) as LedRegion["effect"]["col"];
      const changed = col.some((c, i) => c !== r.effect.col[i]);
      const automation = recolorCurves(r.automation, swap);
      if (!changed && automation === r.automation) return [id, r];
      return [id, { ...r, effect: changed ? { ...r.effect, col } : r.effect, automation }];
    })
  );
}

/**
 * Every region in the two colors `to`, also those holding others (left from older colors,
 * picked by hand): each color becomes the one whose old color in `from` is nearer in hue, and
 * the first two in a region's slots stay two. Black, white and greys stay.
 */
export function unifyColors(
  regions: Record<string, LedRegion>,
  from: [Rgb, Rgb],
  to: [Rgb, Rgb]
): Record<string, LedRegion> {
  const [main, accent] = from.map((c) => hueOf(c).h);
  /** Below 0: nearer to the main color. */
  const lean = (c: Rgb) => hueGap(hueOf(c).h, main) - hueGap(hueOf(c).h, accent);
  return Object.fromEntries(
    Object.entries(regions).map(([id, r]) => {
      if (!r.effect) return [id, r];
      const colors = usedColors([r]).filter((c) => !isNeutral(c));
      const swap = new Map(colors.map((c) => [key(c), to[lean(c) <= 0 ? 0 : 1]]));
      const slots = colors.filter((c) => r.effect.col.some((x) => key(x) === key(c)));
      if (slots.length > 1) {
        const first = lean(slots[0]) <= lean(slots[1]) ? 0 : 1;
        swap.set(key(slots[0]), to[first]).set(key(slots[1]), to[1 - first]);
      }
      const col = r.effect.col.map((c) => swap.get(key(c)) ?? c) as LedRegion["effect"]["col"];
      return [
        id,
        { ...r, effect: { ...r.effect, col }, automation: recolorCurves(r.automation, swap) }
      ];
    })
  );
}
