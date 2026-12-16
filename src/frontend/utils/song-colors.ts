import type { Rgb } from "@backend/nest/features/led/led.types";
import type { SongAnalysis } from "@backend/nest/features/song-analysis/song-analysis.service";
import { cleanPair } from "./song-palette";

/**
 * A song's two colors (main and accent): the user's own, else its cover art's,
 * else picked from its character (AudioMuse-AI export) and key. The same song
 * always gets the same colors.
 */

/** Hues (degrees) per color family; the song's key picks one. */
const HARD_HUES = [0, 330, 15, 280];
const BRIGHT_HUES = [40, 185, 95, 320, 200];
const CALM_HUES = [220, 265, 170];

/** Circle-of-fifths position of a key: neighbouring keys get neighbouring colors. */
const FIFTHS = ["C", "G", "D", "A", "E", "B", "F#", "C#", "G#", "D#", "A#", "F"];
const FLATS: Record<string, string> = { Db: "C#", Eb: "D#", Gb: "F#", Ab: "G#", Bb: "A#" };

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

/**
 * The song's main and accent color: hard songs (aggressive) get reds and purples,
 * bright ones (happy, party) warm and fresh hues, calm ones (relaxed, sad) blues.
 */
export function songColors(analysis: SongAnalysis | null, random: () => number): [Rgb, Rgb] {
  let hues = BRIGHT_HUES;
  let pick = random();
  if (analysis) {
    const r = analysis.featureRanks;
    const hard = r.aggressive - (r.happy + r.party) / 2;
    const calm = (r.relaxed + r.sad) / 2 - analysis.energyRank;
    hues = calm > 0.25 ? CALM_HUES : hard > 0.1 ? HARD_HUES : BRIGHT_HUES;
    const key = analysis.key ? (FLATS[analysis.key] ?? analysis.key) : null;
    const fifth = key ? FIFTHS.indexOf(key) : -1;
    if (fifth >= 0) pick = (fifth + (analysis.scale === "minor" ? 0.5 : 0)) / FIFTHS.length;
  }
  const hue = hues[Math.floor(pick * hues.length) % hues.length];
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

/** The song's two colors: the user's own, else the cover's or its character's, cleaned up for LEDs. */
export function songPair(
  songId: string,
  analysis: SongAnalysis | null,
  coverColors?: [Rgb, Rgb] | null,
  songPalette?: [Rgb, Rgb] | null
): [Rgb, Rgb] {
  if (songPalette) return songPalette;
  const rules = songColors(analysis, seeded(songId));
  return cleanPair(coverColors ?? rules, seeded(`${songId}|colors`)());
}
