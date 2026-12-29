import type { Rgb, WledEffect } from "@backend/nest/features/led/led.types";
import { beatsBetween, steadyTempo } from "@backend/nest/features/led/tempo";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { renderFest } from "./fest-render";

/** Tempo of the previews when no song is loaded. */
const DEFAULT_BPM = 128;

/** Rainbow lookup for palette effects in the previews (WLED's own palette needs the device). */
const RAINBOW = new Uint8Array(256 * 3);
for (let i = 0; i < 256; i++) {
  const k = (i / 256) * 6;
  const f = (n: number) => 255 * (1 - Math.max(0, Math.min((n + k) % 6, 4 - ((n + k) % 6), 1)));
  RAINBOW.set([f(5), f(3), f(1)], i * 3);
}

/**
 * Small animated strip previews for the effect picker, drawn with the exact port
 * of the festival_fx effects (fest-render.ts).
 */

/** Preview colors: effect color, background, third color. */
export const PREVIEW_COLORS: [Rgb, Rgb, Rgb] = [
  [255, 120, 0],
  [0, 0, 0],
  [0, 190, 255]
];

/**
 * Cycles of `period` beats a preview has run: with the song playing its cycles start on the
 * song's bars, as heard; else at the song's tempo by the clock (`now`, ms).
 */
export function previewPosition(now: number, period: number): number {
  const { ws, heardTimeMs, bpm, tempo, barTimesMs } = useWavesurferStore.getState();
  const beatMs = 60000 / (bpm ?? DEFAULT_BPM);
  if (!ws?.isPlaying() || !heardTimeMs || !barTimesMs.length) return now / (beatMs * period);
  const position =
    beatsBetween(tempo ?? steadyTempo(beatMs), barTimesMs[0], heardTimeMs()) / period;
  // before the first bar: the same place in a cycle, without cycles below 0
  return position < 0 ? position - Math.floor(position) : position;
}

/**
 * One preview frame as RGB triplets for `len` pixels (null: no preview for this
 * effect). `pos` = cycles since the start; `newCycle` = first frame of a cycle.
 */
export function previewFrame(
  name: string,
  effect: WledEffect,
  len: number,
  pos: number,
  newCycle: boolean
): Uint8Array | null {
  // WLED's Solid: just its color
  if (name === "Solid") {
    const out = new Uint8Array(len * 3);
    for (let i = 0; i < len; i++) out.set(effect.col[0], i * 3);
    return out;
  }
  const cycle = Math.floor(pos);
  return renderFest({
    name,
    effect,
    len,
    cycle,
    frac: pos - cycle,
    palette: effect.pal ? RAINBOW : null,
    newCycle
  });
}
