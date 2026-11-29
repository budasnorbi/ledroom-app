import type { Rgb } from "@backend/nest/features/led/led.types";

/**
 * A song's two colors from its cover art: the cover's strongest hue (main) and
 * the strongest one clearly apart from it (accent), as full LED colors. Grey,
 * black and white parts don't count; a cover without real color gives none.
 */

/** Cover pixels looked at (the image is scaled to this square). */
const SIZE = 48;
/** Hue histogram resolution (degrees per bin). */
const BIN_DEG = 10;
/** Pixels less saturated or darker than this don't count. */
const MIN_SAT = 0.3;
const MIN_VAL = 0.25;
/**
 * Browns, skin and wood (orange hues, dull or dark) don't count either: they
 * turn into a muddy orange on LEDs.
 */
const BROWN_HUES: [number, number] = [5, 50];
const BROWN_MAX_SAT = 0.6;
const BROWN_MAX_VAL = 0.6;
/** Share of the image (weighted) a cover's colors must cover to be used at all. */
const MIN_COLOR_SHARE = 0.04;
/** The accent's hue is at least this far from the main color's. */
const MIN_ACCENT_GAP_DEG = 60;
/** An accent weaker than this share of the main hue is not the cover's: one is derived instead. */
const MIN_ACCENT_SHARE = 0.12;
/** Derived accent: this far round the color wheel from the main color. */
const DERIVED_ACCENT_DEG = 150;

function hsvOf(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const v = max / 255;
  const s = max ? d / max : 0;
  if (!d) return [0, s, v];
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, v];
}

function rgbOf(h: number, s: number, v: number): Rgb {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [f(5), f(3), f(1)];
}

const hueGap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
};

/** Main and accent color from RGBA pixels (canvas image data), or null for a colorless image. */
export function dominantColors(rgba: Uint8ClampedArray | Uint8Array): [Rgb, Rgb] | null {
  const bins = 360 / BIN_DEG;
  const weight = new Array<number>(bins).fill(0);
  // per bin, the weighted sum of hue vectors: the bin's exact (circular mean) hue
  const sx = new Array<number>(bins).fill(0);
  const sy = new Array<number>(bins).fill(0);
  let total = 0;
  const pixels = rgba.length / 4;
  for (let i = 0; i < rgba.length; i += 4) {
    const [h, s, v] = hsvOf(rgba[i], rgba[i + 1], rgba[i + 2]);
    if (s < MIN_SAT || v < MIN_VAL) continue;
    if (h >= BROWN_HUES[0] && h <= BROWN_HUES[1] && (s < BROWN_MAX_SAT || v < BROWN_MAX_VAL))
      continue;
    // vivid parts count most: a small neon logo beats a large dull background
    const w = s * s * v * v;
    const bin = Math.floor(h / BIN_DEG) % bins;
    weight[bin] += w;
    sx[bin] += w * Math.cos((h * Math.PI) / 180);
    sy[bin] += w * Math.sin((h * Math.PI) / 180);
    total += w;
  }
  if (total / pixels < MIN_COLOR_SHARE) return null;
  // neighbouring bins count together, so a hue on a bin edge isn't split
  const smooth = weight.map(
    (w, i) => w + 0.5 * (weight[(i + 1) % bins] + weight[(i + bins - 1) % bins])
  );
  const hueOfBin = (i: number) => ((Math.atan2(sy[i], sx[i]) * 180) / Math.PI + 360) % 360;
  const best = smooth.indexOf(Math.max(...smooth));
  const mainHue = hueOfBin(best);
  let accentBin = -1;
  smooth.forEach((w, i) => {
    if (weight[i] > 0 && hueGap(hueOfBin(i), mainHue) >= MIN_ACCENT_GAP_DEG) {
      if (accentBin < 0 || w > smooth[accentBin]) accentBin = i;
    }
  });
  const accentHue =
    accentBin >= 0 && smooth[accentBin] >= MIN_ACCENT_SHARE * smooth[best]
      ? hueOfBin(accentBin)
      : (mainHue + DERIVED_ACCENT_DEG) % 360;
  return [rgbOf(mainHue, 1, 1), rgbOf(accentHue, 0.85, 1)];
}

/** Colors per cover URL (a cover is read once per app run). */
const cache = new Map<string, [Rgb, Rgb] | null>();

/** The song's two colors from its cover art (`image://` URL), or null without a usable cover. */
export async function coverColors(url: string | null | undefined): Promise<[Rgb, Rgb] | null> {
  if (!url) return null;
  if (cache.has(url)) return cache.get(url)!;
  let colors: [Rgb, Rgb] | null = null;
  try {
    const res = await fetch(url);
    if (res.ok) {
      const bitmap = await createImageBitmap(await res.blob(), {
        resizeWidth: SIZE,
        resizeHeight: SIZE,
        resizeQuality: "medium"
      });
      const canvas = new OffscreenCanvas(SIZE, SIZE);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0);
        colors = dominantColors(ctx.getImageData(0, 0, SIZE, SIZE).data);
      }
      bitmap.close();
    }
  } catch {
    colors = null;
  }
  cache.set(url, colors);
  return colors;
}
