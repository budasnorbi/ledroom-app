/**
 * How much light the effects and shows give, drawn with the app's own renderer.
 *   light.cjs profiles <catalog.json> <out.json>
 *       every Fest effect over a cycle, for each of VARIANTS: light, beat position, movement
 *   light.cjs show <catalog.json> <song.json> <show.json> [out.json]
 *       a show's light, all layers together: printed per rekordbox phrase, per beat in out.json
 * Light = the mean over the strip of each LED's brightest channel (so a pure red counts
 * as much as white), at 0..1 of full.
 */
import type {
  Region,
  WledCatalog,
  WledEffect
} from "../../src/backend/nest/features/led/led.types";
import { effectAt, regionClockAt } from "../../src/backend/nest/features/led/automation";
import { resolveRegions } from "../../src/backend/nest/features/led/region-links";
import { effectWithDefaults } from "../../src/backend/nest/features/led/effect-defaults";
import { paletteLut, renderFest } from "../../src/frontend/utils/fest-render";
import { screenOver } from "../../src/frontend/utils/stage-frames";
import fs from "fs";

const LEDS = 120;
/** Frames per cycle, and cycles (some looks change from cycle to cycle). */
const STEPS = 32;
const CYCLES = 4;
/** Frames per beat a show is measured at. */
const PER_BEAT = 12;

/** Slider changes the generator may make to get more light out of a look, mildest first (SETTINGS in make_show.py). */
const VARIANTS: Record<string, Partial<WledEffect>> = {
  stock: {},
  copies: { c3: 31 },
  wide: { ix: 200 },
  full: { ix: 200, c3: 31 },
  /** The DJ's kick pulse (SETTINGS in make_show.py), only used for that. */
  tuned: { ix: 112, c1: 255, c2: 255, c3: 31 }
};

const light = (rgb: Uint8Array) => {
  let sum = 0;
  for (let i = 0; i < rgb.length; i += 3) sum += Math.max(rgb[i], rgb[i + 1], rgb[i + 2]);
  return sum / (rgb.length / 3) / 255;
};
const round = (v: number) => Math.round(v * 1000) / 1000;

function profile(name: string, effect: WledEffect) {
  const perStep = new Array<number>(STEPS).fill(0);
  let motion = 0;
  let prev: Uint8Array | null = null;
  for (let cycle = 0; cycle < CYCLES; cycle++)
    for (let s = 0; s < STEPS; s++) {
      const input = { name, effect, len: LEDS, cycle, frac: s / STEPS, palette: null };
      const rgb = renderFest({ ...input, newCycle: s === 0 });
      if (!rgb) return null;
      perStep[s] += light(rgb) / CYCLES;
      if (prev) for (let i = 0; i < rgb.length; i++) motion += Math.abs(rgb[i] - prev[i]) / 255;
      prev = rgb;
    }
  const max = Math.max(...perStep);
  return {
    light: round(perStep.reduce((a, b) => a + b, 0) / STEPS),
    /** Where in the cycle it is brightest, and how much it dips (0 = steady). */
    peak: round(perStep.indexOf(max) / STEPS),
    depth: round(max ? 1 - Math.min(...perStep) / max : 0),
    /** Share of the strip's light that changes over a cycle. */
    motion: round(motion / CYCLES / LEDS / 3)
  };
}

function profiles(catalog: WledCatalog) {
  const white: WledEffect["col"] = [
    [255, 255, 255],
    [0, 0, 0],
    [0, 0, 0]
  ];
  const base = { fx: 0, sx: 200, ix: 128, c1: 128, c2: 128, c3: 16, pal: 0 };
  const flags = { o1: false, o2: false, o3: false };
  const out: Record<string, Record<string, unknown>> = {};
  catalog.effects.forEach((name, fx) => {
    if (!name.startsWith("Fest ")) return;
    const stock = effectWithDefaults(catalog.fxdata[fx], fx, { ...base, ...flags, col: white });
    for (const [variant, params] of Object.entries(VARIANTS)) {
      const p = profile(name, { ...stock, ...flags, pal: 0, col: white, ...params });
      if (p) (out[name] ??= {})[variant] = p;
    }
  });
  return out;
}

/** The usual beat length (ms). */
const median = (beats: number[]) =>
  beats
    .slice(1)
    .map((ms, i) => ms - beats[i])
    .sort((a, b) => a - b)[beats.length >> 1];

function showLight(catalog: WledCatalog, beats: number[], stored: Region[]) {
  const grid = { beatTimesMs: beats, firstBarMs: beats[0], bpm: 60000 / median(beats) };
  const { regions } = resolveRegions(stored, grid);
  return beats.map((ms, b) => {
    const beatMs = (beats[b + 1] ?? ms + (ms - beats[b - 1])) - ms;
    let sum = 0;
    for (let k = 0; k < PER_BEAT; k++) {
      const t = ms + (beatMs * k) / PER_BEAT;
      const strip = new Uint8Array(LEDS * 3);
      const on = regions.filter((r) => !r.hidden && r.startMs <= t && t < r.endMs);
      for (const r of on.sort((x, y) => (x.layer ?? 0) - (y.layer ?? 0))) {
        const effect = effectAt(r.effect, r.automation, t - r.startMs);
        let rgb: Uint8Array | null;
        if (effect.fx === 0)
          rgb = Uint8Array.from({ length: LEDS * 3 }, (_, i) => effect.col[0][i % 3]);
        else {
          const { position } = regionClockAt(r, beatMs, t - r.startMs);
          const cycle = Math.floor(position);
          const palette = paletteLut(effect.pal, catalog.paletteDefs[`${effect.pal}`], effect.col);
          const name = effect.fxName ?? catalog.effects[effect.fx];
          const at = { cycle, frac: position - cycle, palette, newCycle: false };
          rgb = renderFest({ name, effect, len: LEDS, ...at });
        }
        if (!rgb) continue;
        const bri = effect.bri ?? 255;
        screenOver(
          strip,
          rgb.map((v) => (v * bri) / 255),
          0
        );
      }
      sum += light(strip) / PER_BEAT;
    }
    return round(sum);
  });
}

const [command, catalogPath, ...files] = process.argv.slice(2);
const read = (path: string) => JSON.parse(fs.readFileSync(path, "utf8"));
const catalog = read(catalogPath) as WledCatalog;
if (command === "profiles") fs.writeFileSync(files[0], JSON.stringify(profiles(catalog)));
else if (command === "show") {
  const song = read(files[0]);
  const beats = (song.beats as { ms: number }[]).map((b) => b.ms);
  const perBeat = showLight(catalog, beats, read(files[1]).regions);
  if (files[2]) fs.writeFileSync(files[2], JSON.stringify(perBeat));
  for (const p of song.phrases.phrases as { beat: number; endBeat: number; label: string }[]) {
    const part = perBeat.slice(p.beat - 1, p.endBeat - 1);
    const mean = part.reduce((a, b) => a + b, 0) / (part.length || 1);
    const bars = `${Math.floor((p.beat - 1) / 4) + 1}-${Math.floor((p.endBeat - 1) / 4)}`;
    const percent = `${Math.round(mean * 100)}%`.padStart(4);
    console.log(
      `${bars.padEnd(8)} ${p.label.padEnd(10)} ${percent} ${"#".repeat(Math.round(mean * 50))}`
    );
  }
} else throw new Error(`Unknown command ${command}`);
