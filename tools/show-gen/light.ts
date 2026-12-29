/**
 * How much light the effects and shows give, drawn with the app's own renderer.
 *   light.cjs profiles <catalog.json> <out.json> [part parts]
 *       every effect the app can draw over a cycle, for each of VARIANTS: light, beat position, movement;
 *       and the slider settings that make another look of it (ownSettings)
 *   light.cjs settings <profiles.json> <own-settings.ts>
 *       the table LEDroom's Versions take a song's own sliders from (src/frontend/utils/own-settings.ts)
 *   light.cjs show <catalog.json> <song.json> <show.json> [out.json]
 *       a show's light, all layers together: printed per rekordbox phrase, per beat in out.json
 *   light.cjs check <catalog.json> <song.json> <show.json> <deep.json>
 *       timing check (timingCheck), as JSON: { summary, findings }
 *   light.cjs report <catalog.json> <shows.json> <work folder> <part> <parts>
 *       timing check of every parts-th show of db.cjs shows, with the analyses in the work folder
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
import { steadyTempo, tempoOf, type Tempo } from "../../src/backend/nest/features/led/tempo";
import { effectWithDefaults } from "../../src/backend/nest/features/led/effect-defaults";
import { paletteLut, renderFest } from "../../src/frontend/utils/fest-render";
import { MAX_LOOK_COPIES } from "../../src/frontend/utils/fest-looks";
import openings from "../../src/frontend/utils/openings.json";
import { screenOver } from "../../src/frontend/utils/stage-frames";
import fs from "fs";
import path from "path";

const LEDS = 120;
/** Frames per cycle, and cycles (some looks change from cycle to cycle). */
const STEPS = 32;
const CYCLES = 4;
/** Share of full brightness an LED must rise or fall to count as going on or off. */
const BLINK = 0.35;
/** Frames per beat a show is measured at. */
const PER_BEAT = 12;

/** Slider changes the generator may make to get more light out of a look, mildest first (SETTINGS in make_show.py). */
const VARIANTS: Record<string, Partial<WledEffect>> = {
  stock: {},
  copies: { c3: 31 },
  wide: { ix: 200 },
  full: { ix: 200, c3: 31 },
  /** The DJ's kick pulse (SETTINGS in make_show.py), only used for that. */
  tuned: { ix: 112, c1: 255, c2: 255, c3: 31 },
  /** A build's look at its end, only for how bright that is. */
  open: { ix: 255 }
};
/** What else sets a build's look at its end, as make_show.py plays it. */
const OPEN: Record<string, Partial<WledEffect>> = {
  /** Its sway (TUNE): without it, it opens a half brighter. */
  "Fest Spotlight": { c3: 16 }
};

const light = (rgb: Uint8Array) => {
  let sum = 0;
  for (let i = 0; i < rgb.length; i += 3) sum += Math.max(rgb[i], rgb[i + 1], rgb[i + 2]);
  return sum / (rgb.length / 3) / 255;
};
const round = (v: number) => Math.round(v * 1000) / 1000;

/**
 * In two colors, as shows play it. `blinks`: how often an LED goes on and off over a cycle (the
 * strip's mean): a whole strip of fast ones reads as a strobe; one color turning into the other
 * blinks too. `swing`: how far an LED goes between its brightest and darkest (the strip's mean,
 * 0-1): copies melting into one wall hardly change, however much moves within it. `peak2`, `depth2` and
 * `env2`: profile()'s peak, depth and env in these colors (Dots Sway Hue peaks half a cycle later than in white).
 */
function inColors(name: string, white: WledEffect) {
  const col: WledEffect["col"] = [[255, 0, 0], [0, 0, 0], [0, 0, 255]]; // prettier-ignore
  const effect = { ...white, col };
  // per LED and color: the last brightest or darkest value, and which way it goes from there
  const extreme = new Float32Array(LEDS * 3);
  const way = new Int8Array(LEDS * 3);
  const turns = [0, 0, 0];
  const low = new Uint8Array(LEDS * 3).fill(255);
  const high = new Uint8Array(LEDS * 3);
  const perStep = new Array<number>(STEPS).fill(0);
  for (let f = 0; f < CYCLES * STEPS; f++) {
    const at = { cycle: Math.floor(f / STEPS), frac: (f % STEPS) / STEPS };
    const input = { name, effect, len: LEDS, ...at, palette: null, newCycle: f % STEPS === 0 };
    const rgb = renderFest(input);
    if (rgb) perStep[f % STEPS] += light(rgb) / CYCLES;
    rgb?.forEach((v, i) => {
      low[i] = Math.min(low[i], v);
      high[i] = Math.max(high[i], v);
      const d = v / 255 - extreme[i];
      const on = Math.sign(d) === way[i];
      if (!d || (!on && Math.abs(d) <= BLINK)) return;
      if (way[i] && !on) turns[i % 3]++;
      way[i] = Math.sign(d);
      extreme[i] = v / 255;
    });
  }
  let swing = 0;
  for (let i = 0; i < high.length; i += 3)
    swing += Math.max(...[0, 1, 2].map((c) => high[i + c] - low[i + c])) / 255 / LEDS;
  const max = Math.max(...perStep);
  return {
    blinks: round(Math.max(...turns) / 2 / CYCLES / LEDS),
    swing: round(swing),
    peak2: round(perStep.indexOf(max) / STEPS),
    depth2: round(max ? 1 - Math.min(...perStep) / max : 0),
    env2: perStep.map((v) => Math.round((max ? v / max : 0) * 100) / 100)
  };
}

/** The light when the third color slot is lit too, as most looks play it: Beat Chase doubles. Fest looks
 * only blend towards that color, measured alike for all of them: skipped, it takes 10 s. */
function bothColors(name: string, white: WledEffect) {
  const effect = { ...white, col: [white.col[0], white.col[1], white.col[0]] as WledEffect["col"] };
  let sum = 0;
  for (let f = 0; f < CYCLES * STEPS; f++) {
    const at = { cycle: Math.floor(f / STEPS), frac: (f % STEPS) / STEPS };
    const input = { name, effect, len: LEDS, ...at, palette: null, newCycle: f % STEPS === 0 };
    sum += light(renderFest(input)!);
  }
  return round(sum / CYCLES / STEPS);
}

/** `shape` alone: what tells looks apart, in a third of the time. */
function profile(name: string, effect: WledEffect, shape = false) {
  const perStep = new Array<number>(STEPS).fill(0);
  const fluxStep = new Array<number>(STEPS).fill(0);
  let motion = 0;
  let shapes = 0;
  let lit = 0;
  let edge = 0;
  let prev: Uint8Array | null = null;
  for (let cycle = 0; cycle < CYCLES; cycle++)
    for (let s = 0; s < STEPS; s++) {
      const input = { name, effect, len: LEDS, cycle, frac: s / STEPS, palette: null };
      const rgb = renderFest({ ...input, newCycle: s === 0 });
      if (!rgb) return null;
      perStep[s] += light(rgb) / CYCLES;
      for (let i = 0; i < LEDS; i++) {
        const v = rgb[i * 3] / 255;
        const before = i ? rgb[i * 3 - 3] / 255 : 0;
        if (v > 0.25) lit++;
        if (v > 0.25 && before <= 0.25) shapes++;
        if (Math.abs(v - before) > 0.35) edge++;
      }
      if (prev) {
        let d = 0;
        for (let i = 0; i < rgb.length; i++) d += Math.abs(rgb[i] - prev[i]) / 255;
        motion += d;
        fluxStep[s] += d / CYCLES;
      }
      prev = rgb;
    }
  const max = Math.max(...perStep);
  const frames = CYCLES * STEPS;
  return {
    /** What the eye tells looks apart by: how many shapes, the share they cover, how many of their edges are hard. */
    shapes: round(shapes / frames),
    lit: round(lit / frames / LEDS),
    sharp: round(shapes ? Math.min(1, edge / shapes / 2) : 0),
    light: round(perStep.reduce((a, b) => a + b, 0) / STEPS),
    ...(shape || name.startsWith("Fest ") ? {} : { both: bothColors(name, effect) }),
    /** Where in the cycle it is brightest, and how much it dips (0 = steady). */
    peak: round(perStep.indexOf(max) / STEPS),
    depth: round(max ? 1 - Math.min(...perStep) / max : 0),
    /** Share of the strip's light that changes over a cycle. */
    motion: round(motion / CYCLES / LEDS / 3),
    ...(shape ? { blinks: 0, swing: 0 } : inColors(name, effect)),
    /** The light over one cycle (STEPS frames, 1 = its brightest): what fits it to a region's hits. */
    env: perStep.map((v) => Math.round((max ? v / max : 0) * 100) / 100),
    /** How much the strip changes into each frame of the cycle (1 = the most): movement on the beat. */
    flux: fluxStep.map((v) => Math.round((v / (Math.max(...fluxStep) || 1)) * 100) / 100)
  };
}

type Profile = NonNullable<ReturnType<typeof profile>>;

/** A profile as a point: near ones look alike. */
const seenAs = (p: Profile) => [
  Math.log2(1 + p.shapes),
  2 * p.lit,
  p.sharp,
  Math.min(p.motion, 4) / 2,
  p.depth,
  ...p.env.filter((_, i) => i % 4 === 0).map((v) => v / 3),
  ...p.flux.filter((_, i) => i % 4 === 0).map((v) => v / 3)
];
const apart = (a: Profile, b: Profile) => {
  const [x, y] = [seenAs(a), seenAs(b)];
  return Math.hypot(...x.map((v, i) => v - y[i]));
};

/** Slider settings tried per effect, and how many of them are kept. */
const TRIES = 60;
const KEPT = 24;
/** Two settings of an effect this far apart are two looks: 3 of 4 effects have another family's nearer. */
const APART = 0.55;

/**
 * Slider settings that make another look of an effect, the most different first: with only the stock
 * ones an effect looked the same in every song. Spread evenly over the sliders the effect has.
 */
function ownSettings(name: string, sliders: string, stock: WledEffect, known: Profile[]) {
  const has = sliders.split(",");
  const params = (["ix", "c1", "c2", "c3"] as const).filter((_, i) => has[i + 1]);
  if (!params.length) return [];
  const tried = Array.from({ length: TRIES }, (_, n) => {
    const set: Partial<WledEffect> = {};
    params.forEach((param, i) => {
      // a step no two sliders share fills their space evenly
      const at = ((n + 1) * [0.618034, 0.754878, 0.819173, 0.856675][i]) % 1;
      // a look has at most 6 copies; other counts (steps, zones) go up to 16 or 31
      const count =
        has[4] === "Copies" ? 1 + Math.floor(at * MAX_LOOK_COPIES) : Math.round(at * 31);
      set[param] = param === "c3" ? count : Math.round(16 + at * 224);
    });
    return { set, p: profile(name, { ...stock, ...set }, true) };
  });
  const seen = [...known];
  const out: (Profile & { set: Partial<WledEffect> })[] = [];
  while (out.length < KEPT) {
    const left = tried.flatMap(({ set, p }) =>
      p ? [{ set, p, far: Math.min(...seen.map((q) => apart(p, q))) }] : []
    );
    const best = left.sort((a, b) => b.far - a.far)[0];
    if (!best || best.far < APART) break;
    seen.push(best.p);
    out.push({ set: best.set, ...profile(name, { ...stock, ...best.set })! });
  }
  return out;
}

function profiles(catalog: WledCatalog, part = 0, parts = 1) {
  const white: WledEffect["col"] = [
    [255, 255, 255],
    [0, 0, 0],
    [0, 0, 0]
  ];
  const base = { fx: 0, sx: 200, ix: 128, c1: 128, c2: 128, c3: 16, pal: 0 };
  const flags = { o1: false, o2: false, o3: false };
  const out: Record<string, Record<string, unknown>> = {};
  // every effect the app can draw (Fest and Beat ones); profile() skips the rest
  catalog.effects.forEach((name, fx) => {
    if (fx % parts !== part) return;
    const stock = effectWithDefaults(catalog.fxdata[fx], fx, { ...base, ...flags, col: white });
    for (const [variant, params] of Object.entries(VARIANTS)) {
      const opens = variant === "open" && (openings as Record<string, { slider: string }>)[name];
      const set = opens ? { ...OPEN[name], [opens.slider]: 255 } : params;
      const p = profile(name, { ...stock, ...flags, pal: 0, col: white, ...set });
      if (p) (out[name] ??= {})[variant] = p;
    }
    if (!out[name]) return;
    const usual = Object.entries(out[name]).filter(([variant]) => variant !== "open");
    const known = usual.map(([, p]) => p as Profile);
    const white1 = { ...stock, ...flags, pal: 0, col: white };
    for (const own of ownSettings(name, catalog.fxdata[fx].split(";")[0], white1, known))
      out[name][`own ${Object.entries(own.set).flat().join(" ")}`] = own;
  });
  return out;
}

/**
 * The settings of ownSettings() that may stand in for an effect's stock ones anywhere: about as bright,
 * brightest at the same place of the cycle, no more blinking.
 */
function safeSettings(all: Record<string, Record<string, Profile & { set?: object }>>) {
  const rows = Object.entries(all).flatMap(([name, { stock, ...rest }]) => {
    const safe = Object.values(rest).filter((p) => {
      const sits = (depth: number, usual: number, by: number) =>
        depth < 0.3 || (usual >= 0.3 && Math.min(Math.abs(by), 1 - Math.abs(by)) <= 1 / STEPS);
      return (
        p.set &&
        p.light >= 0.8 * stock.light &&
        p.blinks <= Math.max(1, stock.blinks) &&
        p.swing >= 0.8 * Math.min(stock.swing, 0.5) &&
        // in white and in the song's two colors
        sits(p.depth, stock.depth, p.peak - stock.peak) &&
        sits(p.depth2, stock.depth2, p.peak2 - stock.peak2)
      );
    });
    return safe.length
      ? [`  ${JSON.stringify(name)}: ${JSON.stringify(safe.map((p) => p.set))}`]
      : [];
  });
  return `// Generated (tools/show-gen/light.ts settings, see its README) - do not edit.
import type { WledEffect } from "@backend/nest/features/led/led.types";

type Sliders = Partial<Pick<WledEffect, "ix" | "c1" | "c2" | "c3">>;

/** Slider settings that make another look of an effect, as bright and on the beat as its stock ones. */
export const OWN_SETTINGS: Record<string, Sliders[]> = {
${rows.join(",\n")}
};
`;
}

/** The usual beat length (ms). */
const median = (beats: number[]) =>
  beats
    .slice(1)
    .map((ms, i) => ms - beats[i])
    .sort((a, b) => a - b)[beats.length >> 1];

const resolved = (beats: number[], stored: Region[], tempo: Tempo) =>
  resolveRegions(stored, {
    beatTimesMs: beats,
    firstBarMs: beats[0],
    bpm: 60000 / tempo[0].beatMs,
    tempo
  }).regions;
const beatLen = (beats: number[], b: number) =>
  (beats[b + 1] ?? beats[b] + (beats[b] - beats[b - 1])) - beats[b];

/** Light of the given regions (all layers screened together) at time t. */
function lightAt(catalog: WledCatalog, regions: Region[], t: number, tempo: Tempo) {
  return light(stripAt(catalog, regions, t, tempo));
}

function stripAt(catalog: WledCatalog, regions: Region[], t: number, tempo: Tempo) {
  const strip = new Uint8Array(LEDS * 3);
  const on = regions.filter((r) => !r.hidden && r.startMs <= t && t < r.endMs);
  for (const r of on.sort((x, y) => (x.layer ?? 0) - (y.layer ?? 0))) {
    const effect = effectAt(r.effect, r.automation, t - r.startMs);
    let rgb: Uint8Array | null;
    if (effect.fx === 0)
      rgb = Uint8Array.from({ length: LEDS * 3 }, (_, i) => effect.col[0][i % 3]);
    else {
      const { position } = regionClockAt(r, tempo, t - r.startMs);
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
  return strip;
}

/** PER_BEAT frames of light per beat; the cycles follow the song's `tempo`, as the app's do. */
const beatFrames = (
  catalog: WledCatalog,
  regions: Region[],
  beats: number[],
  b: number,
  tempo: Tempo
) =>
  Array.from({ length: PER_BEAT }, (_, k) =>
    lightAt(catalog, regions, beats[b] + (beatLen(beats, b) * k) / PER_BEAT, tempo)
  );

function showLight(catalog: WledCatalog, beats: number[], stored: Region[], tempo: Tempo) {
  const regions = resolved(beats, stored, tempo);
  return beats.map((_, b) =>
    round(beatFrames(catalog, regions, beats, b, tempo).reduce((a, v) => a + v, 0) / PER_BEAT)
  );
}

const bar = (beat: number) => Math.floor(beat / 4) + 1;

/** Pearson correlation, null when either side does not vary (a still look, no hits). */
export function pearson(x: number[], y: number[]): number | null {
  const n = x.length;
  if (n < 8) return null;
  const mx = x.reduce((s, v) => s + v, 0) / n;
  const my = y.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx > 1e-9 && syy > 1e-9 ? sxy / Math.sqrt(sxx * syy) : null;
}

/**
 * Timing check of a generated show (the DJ's first problem): which looks pulse between the
 * kicks, where the light changes away from where the music changes, drops no brighter than
 * their builds, and stretches where nothing changes. Returns the findings and a summary.
 */
export function timingCheck(
  catalog: WledCatalog,
  beats: number[],
  stored: Region[],
  reasons: { beats: [number, number]; layer: number; look: string; why: string }[],
  deep: {
    stems: Record<string, number[]>;
    bands: Record<string, number[]>;
    facts: { hits: { kick: number[] } };
  },
  tempo: Tempo = steadyTempo(median(beats), beats[0])
) {
  // rounded like make_show.py writes the regions: else a region misses its own first beat
  beats = beats.map((b) => Math.round(b * 1000) / 1000);
  const regions = resolved(beats, stored, tempo);
  const at = (ms: number) => beats.findIndex((b, i) => ms < (beats[i + 1] ?? Infinity) && ms >= b);
  const findings: string[] = [];
  const kick = (b: number) => (deep.facts.hits.kick[4 * b] ?? 0) > 0.4;

  // 1. Pulses between the beats: per region alone, on the beats a kick lands on, where its
  // light dips and peaks within the beat, is the peak on the beat (±1 frame)?
  let offRegions = 0;
  for (const r of regions) {
    // only looks meant for the beat: vocals and quiet parts follow a stem, hats sit between
    // the kicks on purpose, glitter and sparkles twinkle at random
    if (/^(Vocal|Hats|Glitter|Accent)/.test(r.label ?? "") || (r.automation?.bri?.length ?? 0) > 8)
      continue;
    const a = Math.max(0, at(r.startMs));
    const z = at(r.endMs - 1);
    let pulsing = 0;
    let off = 0;
    for (let b = a; b <= z; b++) {
      if (!kick(b) || beats[b] < r.startMs || beats[b + 1] > r.endMs) continue;
      const f = beatFrames(catalog, [r], beats, b, tempo);
      const max = Math.max(...f);
      if (max < 0.02 || 1 - Math.min(...f) / max < 0.25) continue;
      pulsing++;
      const k = f.indexOf(max);
      // lighting up at once on the beat is a hit there, however much it grows after
      if (k > 1 && k < PER_BEAT - 1 && f[0] - f[PER_BEAT - 1] < 0.25 * max) off++;
    }
    if (pulsing >= 4 && off / pulsing > 0.5) {
      offRegions++;
      findings.push(
        `between beats: bars ${bar(a)}-${bar(z)} L${r.layer ?? 0} "${r.label}" peaks off the kick on ${off} of ${pulsing} beats`
      );
    }
  }

  // 2. Where the music changes (stems and bands, 4 beats after vs before) vs where the light does
  const series = [...Object.values(deep.stems), ...Object.values(deep.bands)];
  const mean = (x: number[], a: number, b: number) =>
    x.slice(Math.max(0, a), b).reduce((s, v) => s + v, 0) /
    Math.max(1, Math.min(b, x.length) - Math.max(0, a));
  const novelty = beats.map((_, b) =>
    b < 4
      ? 0
      : series.reduce((s, x) => s + Math.abs(mean(x, b, b + 4) - mean(x, b - 4, b)), 0) /
        series.length
  );
  const changes = novelty
    .map((v, b) => ({ v, b }))
    // one change per bar or so: the 4-beat windows smear a change over a couple of beats
    .filter(
      ({ v, b }) => v >= 0.15 && novelty.slice(Math.max(0, b - 4), b + 5).every((w) => w <= v)
    );
  const edges = new Set<number>();
  for (const r of regions)
    if (r.endMs - r.startMs >= 3.5 * beatLen(beats, Math.max(0, at(r.startMs)))) {
      edges.add(at(r.startMs));
      edges.add(at(r.endMs - 1) + 1);
    }
  let missed = 0;
  let shifted = 0;
  for (const { v, b } of changes) {
    const d = [...edges].map((e) => e - b).sort((x, y) => Math.abs(x) - Math.abs(y))[0] ?? Infinity;
    // 2 beats off can still be the windows' smear; a bar off is what the DJ sees
    if (Math.abs(d) <= 2) continue;
    if (Math.abs(d) <= 8) {
      shifted++;
      findings.push(
        `section: the music changes at bar ${bar(b)} beat ${(b % 4) + 1} (${v.toFixed(2)}), the light ${Math.abs(d)} beats ${d < 0 ? "early" : "late"}`
      );
    } else {
      missed++;
      findings.push(
        `section: the music changes at bar ${bar(b)} beat ${(b % 4) + 1} (${v.toFixed(2)}), the light does not`
      );
    }
  }

  // 3. Drops brighter than their builds (by the generator's reasons)
  const perBeat = showLight(catalog, beats, stored, tempo);
  const runs: { kind: "build" | "drop"; a: number; b: number }[] = [];
  for (const r of reasons.filter((x) => x.layer <= 1).sort((x, y) => x.beats[0] - y.beats[0])) {
    const kind =
      /\bbuild\b/i.test(r.why) && !/drop sound/.test(r.why)
        ? "build"
        : /drop sound/.test(r.why)
          ? "drop"
          : null;
    if (!kind) continue;
    const last = runs[runs.length - 1];
    if (last && last.kind === kind && r.beats[0] <= last.b) last.b = Math.max(last.b, r.beats[1]);
    else runs.push({ kind, a: r.beats[0], b: r.beats[1] });
  }
  let dimDrops = 0;
  runs.forEach((run, i) => {
    const prev = runs[i - 1];
    if (run.kind !== "drop" || prev?.kind !== "build") return;
    const drop = mean(perBeat, run.a, run.b);
    const build = mean(perBeat, prev.a, prev.b);
    if (drop <= build) {
      dimDrops++;
      findings.push(
        `energy: drop bars ${bar(run.a)}-${bar(run.b - 1)} ${Math.round(drop * 100)}% light, its build ${Math.round(build * 100)}%`
      );
    }
  });

  // 4. Stretches where no look starts or ends on any layer
  const starts = [...new Set(regions.flatMap((r) => [at(r.startMs), at(r.endMs - 1) + 1]))].sort(
    (x, y) => x - y
  );
  let still = 0;
  starts.forEach((s, i) => {
    const next = starts[i + 1];
    if (next !== undefined && next - s > 64) {
      still++;
      findings.push(
        `samey: bars ${bar(s)}-${bar(next - 1)}, ${(next - s) / 4} bars without a change`
      );
    }
  });

  // 5. How well the beat looks' light follows the kick (correlation per sixteenth, -1..1),
  // weighted by length: what the generator's fit scoring aims at
  let fitSum = 0;
  let fitLen = 0;
  for (const r of regions) {
    if (!/^(Kick pulse|Bass groove|Drop|Drop accent)\b/.test(r.label ?? "")) continue;
    const a = Math.max(0, at(r.startMs));
    const z = at(r.endMs - 1);
    // light or movement, whichever follows the kick better: a moving look is on the beat
    // when it steps on the beat
    const lit: number[] = [];
    const flux: number[] = [];
    const hits: number[] = [];
    for (let b = a; b <= z; b++) {
      if (beats[b] < r.startMs || (beats[b + 1] ?? Infinity) > r.endMs) continue;
      const len = beatLen(beats, b);
      let prev = stripAt(catalog, [r], beats[b] - len / PER_BEAT, tempo);
      for (let q = 0; q < 4; q++) {
        let l = 0;
        let d = 0;
        for (let k = 3 * q; k < 3 * q + 3; k++) {
          const strip = stripAt(catalog, [r], beats[b] + (len * k) / PER_BEAT, tempo);
          l += light(strip) / 3;
          for (let i = 0; i < strip.length; i++) d += Math.abs(strip[i] - prev[i]);
          prev = strip;
        }
        lit.push(l);
        flux.push(d);
        hits.push(deep.facts.hits.kick[4 * b + q] ?? 0);
      }
    }
    const pl = pearson(lit, hits);
    const pf = pearson(flux, hits);
    const c = pl === null ? pf : pf === null ? pl : Math.max(pl, pf);
    if (c === null) continue;
    fitSum += c * lit.length;
    fitLen += lit.length;
  }
  const hitFit = fitLen ? round(fitSum / fitLen) : null;

  return {
    summary: {
      offBeatLooks: offRegions,
      musicChangesMissed: missed,
      lightShifted: shifted,
      dimDrops,
      stillStretches: still,
      hitFit
    },
    findings
  };
}

const [command, catalogPath, ...files] = process.argv.slice(2);
const read = (path: string) => JSON.parse(fs.readFileSync(path, "utf8"));
const catalog = read(catalogPath) as WledCatalog; // `settings`: the profiles
/** The tempo the app plays the song's cycles at. Analyses before 2026-12-24 lack the bpm. */
const songTempo = (song: { bpm?: number }, beats: number[]) =>
  tempoOf({
    bpm: song.bpm ?? 60000 / usualBeat(beats),
    beats: beats.map((offsetMs) => ({ offsetMs })),
    encoderDelayMs: 0
  });
/** The mean beat of an even grid (its beats are whole ms, so the median is up to half a ms off). */
const usualBeat = (beats: number[]) => {
  const mean = (beats[beats.length - 1] - beats[0]) / (beats.length - 1);
  return Math.abs(mean - median(beats)) < 1 ? mean : median(beats);
};
if (command === "profiles")
  fs.writeFileSync(
    files[0],
    JSON.stringify(profiles(catalog, Number(files[1] ?? 0), Number(files[2] ?? 1)))
  );
else if (command === "settings") fs.writeFileSync(files[0], safeSettings(read(catalogPath)));
else if (command === "show") {
  const song = read(files[0]);
  const beats = (song.beats as { ms: number }[]).map((b) => b.ms);
  const perBeat = showLight(catalog, beats, read(files[1]).regions, songTempo(song, beats));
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
} else if (command === "check") {
  const [songFile, showFile, deepFile] = files;
  const show = read(showFile);
  const song = read(songFile);
  const beats = (song.beats as { ms: number }[]).map((b) => b.ms);
  const result = timingCheck(
    catalog,
    beats,
    show.regions,
    show.reasons ?? [],
    read(deepFile),
    songTempo(song, beats)
  );
  console.log(JSON.stringify(result));
} else if (command === "report") {
  const [showsFile, work, part, parts] = files;
  const shows = read(showsFile) as {
    songId: string;
    regions: Region[];
    reasons: Parameters<typeof timingCheck>[3];
    by: string;
  }[];
  const results = shows
    .filter((_, i) => i % Number(parts) === Number(part))
    .map(({ songId, regions, reasons, by }) => {
      // cut short by a stop or a full disk: as if missing, the other songs are still checked
      const saved = (name: string) => {
        try {
          return read(path.join(work, songId, name));
        } catch {
          return undefined;
        }
      };
      const song = saved("song.json");
      const deep = saved("deep.json");
      if (!song || !deep?.facts) return { songId, by, problem: "no analysis on this computer" };
      const beats = (song.beats as { ms: number }[]).map((b) => b.ms);
      const tempo = songTempo(song, beats);
      // most regions start on a beat: if not, the beat grid changed since the analysis
      const onBeat = regions.filter((r) => beats.some((b) => Math.abs(b - r.startMs) < 25));
      if (onBeat.length < regions.length / 2)
        return { songId, by, title: song.title, problem: "analysed on another beat grid" };
      const check = timingCheck(catalog, beats, regions, reasons, deep, tempo);
      return { songId, by, title: song.title, ...check };
    });
  console.log(JSON.stringify(results));
} else throw new Error(`Unknown command ${command}`);
