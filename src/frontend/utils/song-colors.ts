import type { Rgb } from "@backend/nest/features/led/led.types";
import { cleanPair } from "./song-palette";

/**
 * A song's two colors (main and accent): the user's own, else its cover art's,
 * else one of a few bright hues. The same song always gets the same colors.
 */

const HUES = [40, 185, 95, 320, 200];

/** Small deterministic random generator (mulberry32) seeded from a string. */
function seeded(text: string): () => number {
  let a = 0;
  for (let i = 0; i < text.length; i++) a = (Math.imul(a, 31) + text.charCodeAt(i)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hsv(h: number, s: number, v: number): Rgb {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [f(5), f(3), f(1)];
}

/** The song's main and accent color when it has no palette or cover. */
function songColors(random: () => number): [Rgb, Rgb] {
  const hue = HUES[Math.floor(random() * HUES.length) % HUES.length];
  // accent: a strong contrast, a little off the complement so it doesn't look flat
  return [hsv(hue, 1, 1), hsv((hue + 150) % 360, 0.85, 1)];
}

/**
 * The colors of a new effect: the song's main color, the others (the
 * effect's second and third color) black.
 */
export function generatedColors(main: Rgb): [Rgb, Rgb, Rgb] {
  return [main, [0, 0, 0], [0, 0, 0]];
}

/** The song's two colors: the user's own, else the cover's or picked ones, cleaned up for LEDs. */
export function songPair(
  songId: string,
  coverColors?: [Rgb, Rgb] | null,
  songPalette?: [Rgb, Rgb] | null
): [Rgb, Rgb] {
  if (songPalette) return songPalette;
  const rules = songColors(seeded(songId));
  return cleanPair(coverColors ?? rules, seeded(`${songId}|colors`)());
}
