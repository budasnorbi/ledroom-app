/**
 * Song structure from the audio itself: loudness and bass per beat, and from
 * those which beats are calm, build-up or drop. The song is cut into 4-bar
 * blocks from its first downbeat, each block is judged by its sound, and a
 * drop's start is then moved to the bar where the bass comes in.
 */

export type SectionKind = "calm" | "build" | "drop";

/** Per-beat levels, 0..1 within the song (0 = 30 dB below its loud parts or quieter). */
export interface BeatFeatures {
  loud: number[];
  bass: number[];
}

/** Stem lanes from the Demucs envelopes (tools/stems): drum bands and the other stems. */
export const STEM_LANES = ["kick", "snare", "hat", "bass", "other", "vocals"] as const;
export type StemLane = (typeof STEM_LANES)[number];
/** Per beat, 0..1 within the song (like loud / bass), for each stem lane. */
export type StemBeats = Record<StemLane, number[]>;

/** Stem envelopes as served by the backend (SongStemsService): base64 bytes per lane. */
export interface StemEnvelopes {
  fps: number;
  floorDb: number;
  stems: Record<string, Record<string, string>>;
}

/**
 * Drum hits per 16th note (4 steps per beat), from the stems: how sharply the kick
 * and the snare / clap rise in each step, 0..1 (a hit is roughly 0.15 or more).
 */
export interface DrumSteps {
  kick: number[];
  snare: number[];
}

export interface SongStructure extends BeatFeatures {
  /** The song's stems per beat, when it was split (more exact builds and drops). */
  stems?: StemBeats;
  /** Drum hits per 16th note, when the song was split (drop rhythms). */
  steps?: DrumSteps;
  /** Loudness and bass combined, per beat. */
  energy: number[];
  kind: SectionKind[];
  /** Beats inside drops where the music (loudness and bass) drops out: breaks, fills. */
  gap: boolean[];
  /** Block starts (0-based beats), sorted, from 0 to the beat count. */
  boundaries: number[];
  /** Beat index of the grid's first downbeat (blocks are counted from it). */
  firstBar?: number;
}

/** Bass: below this frequency (Hz). */
const BASS_HZ = 150;
/** Dynamic range shown as 0..1 (dB below the song's loud level). */
const RANGE_DB = 30;
/** The song is judged in blocks of this many beats (4 bars) from its first downbeat. */
const BLOCK_BEATS = 16;
/** A quieter stretch of up to this many beats between two drop parts is part of the drop. */
const MAX_DIP_BEATS = 16;
/** How far (beats) a drop start may move to the bar where the bass comes in. */
const DROP_SEARCH_BEATS = 16;
/** Drops shorter than this (beats) are loud moments of a calm part. */
const MIN_DROP_BEATS = 16;
/** Build-up before a drop: the 8 bars before it (less when the music before is shorter). */
const BUILD_BEATS = 32;
/**
 * With stems, a build is found instead: the bars before the drop where the kick
 * or the bass is out (below BUILD_OUT) while snare or hats play (above
 * BUILD_DRUMS_ON), one odd bar allowed, up to BUILD_MAX_BEATS and at least
 * BUILD_MIN_BEATS.
 */
const BUILD_OUT = 0.45;
const BUILD_DRUMS_ON = 0.3;
const BUILD_MIN_BEATS = 8;
const BUILD_MAX_BEATS = 64;
/** Without a build in the stems, the 8-bar fallback needs this much energy rise over it. */
const BUILD_RISE = 0.05;
/** With stems, a drop needs drums (kick, snare or hats) at least this loud. */
const DROP_DRUMS_ON = 0.2;
/** A drop beat this much quieter than the drop around it is a break. */
const GAP_DROP = 0.3;
/** Breaks are short (up to 2 bars); a longer quiet stretch inside a drop is no break. */
const MAX_BREAK_BEATS = 8;

const mean = (xs: number[], from = 0, to = xs.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += xs[i];
  return to > from ? s / (to - from) : 0;
};

function percentile(xs: number[], p: number): number {
  if (!xs.length) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

/** dB levels → 0..1, where 1 is the song's loud level (95th percentile). */
function scaleDb(db: number[]): number[] {
  const top = percentile(db, 0.95);
  return db.map((v) => Math.max(0, Math.min(1, 1 - (top - v) / RANGE_DB)));
}

/**
 * Loudness and bass level of every beat. `beatMs` is the song time of each beat
 * (the same time the regions use); the last beat lasts as long as the one before.
 */
export function beatFeatures(
  channels: Float32Array[],
  sampleRate: number,
  beatMs: number[]
): BeatFeatures {
  const n = channels[0]?.length ?? 0;
  // one-pole low-pass twice (12 dB/octave) for the bass
  const a = 1 - Math.exp((-2 * Math.PI * BASS_HZ) / sampleRate);
  let y1 = 0;
  let y2 = 0;
  const loudDb: number[] = [];
  const bassDb: number[] = [];
  let sample = 0;
  for (let b = 0; b < beatMs.length; b++) {
    const beatLen =
      b + 1 < beatMs.length ? beatMs[b + 1] - beatMs[b] : beatMs[b] - (beatMs[b - 1] ?? 0);
    const from = Math.max(0, Math.round((beatMs[b] / 1000) * sampleRate));
    const to = Math.min(n, Math.round(((beatMs[b] + beatLen) / 1000) * sampleRate));
    // samples between beats (before the first beat) still run through the filter
    for (; sample < from && sample < n; sample++) {
      let x = 0;
      for (const ch of channels) x += ch[sample];
      x /= channels.length;
      y1 += a * (x - y1);
      y2 += a * (y1 - y2);
    }
    let sumX = 0;
    let sumY = 0;
    for (sample = Math.max(sample, from); sample < to; sample++) {
      let x = 0;
      for (const ch of channels) x += ch[sample];
      x /= channels.length;
      y1 += a * (x - y1);
      y2 += a * (y1 - y2);
      sumX += x * x;
      sumY += y2 * y2;
    }
    const count = Math.max(1, to - from);
    loudDb.push(10 * Math.log10(sumX / count + 1e-12));
    bassDb.push(10 * Math.log10(sumY / count + 1e-12));
  }
  return { loud: scaleDb(loudDb), bass: scaleDb(bassDb) };
}

/** Mean energy of the beats starting in [startMs, endMs) (null when none does). */
export function energyBetween(
  beatMs: number[],
  energy: number[],
  startMs: number,
  endMs: number
): number | null {
  // first beat at or after startMs (binary search)
  let lo = 0;
  let hi = beatMs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beatMs[mid] < startMs) lo = mid + 1;
    else hi = mid;
  }
  let sum = 0;
  let n = 0;
  for (let i = lo; i < beatMs.length && i < energy.length && beatMs[i] < endMs; i++, n++)
    sum += energy[i];
  return n ? sum / n : null;
}

/** Envelope bytes (0..255 = floorDb..0 dBFS) of one stem lane, or null when missing. */
export function stemLane(env: StemEnvelopes, stem: string, field: string): Uint8Array | null {
  const b64 = env.stems[stem]?.[field];
  if (!b64) return null;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Stem levels per beat (song times `beatMs`), each lane scaled like the mix
 * levels: 0..1 over RANGE_DB below the lane's loud level in this song.
 */
export function stemBeats(env: StemEnvelopes, beatMs: number[]): StemBeats | null {
  const sources: Record<StemLane, [string, string]> = {
    kick: ["drums", "kick"],
    snare: ["drums", "snare"],
    hat: ["drums", "hat"],
    bass: ["bass", "level"],
    other: ["other", "level"],
    vocals: ["vocals", "level"]
  };
  const dbPerStep = -env.floorDb / 255;
  const out = {} as StemBeats;
  for (const name of STEM_LANES) {
    const data = stemLane(env, ...sources[name]);
    if (!data) return null;
    const db = beatMs.map((t, b) => {
      const next = b + 1 < beatMs.length ? beatMs[b + 1] : t + (t - (beatMs[b - 1] ?? 0));
      const from = Math.max(0, Math.floor((t / 1000) * env.fps));
      const to = Math.max(from + 1, Math.floor((next / 1000) * env.fps));
      let sum = 0;
      for (let i = from; i < to; i++) sum += data[i] ?? 0;
      return env.floorDb + (sum / (to - from)) * dbPerStep;
    });
    out[name] = scaleDb(db);
  }
  return out;
}

/** Envelope frames over which a hit's rise is measured (30 ms at 100 per second). */
const ONSET_FRAMES = 3;

/**
 * Drum hits per 16th note (4 steps per beat of `beatMs`): per step the sharpest
 * rise of the kick and of the snare envelope, 0..1 of the full byte range.
 */
export function drumSteps(env: StemEnvelopes, beatMs: number[]): DrumSteps | null {
  const kick = stemLane(env, "drums", "kick");
  const snare = stemLane(env, "drums", "snare");
  if (!kick || !snare) return null;
  const rise = (data: Uint8Array, from: number, to: number) => {
    let best = 0;
    for (let i = Math.max(ONSET_FRAMES, from); i < to && i < data.length; i++)
      best = Math.max(best, data[i] - data[i - ONSET_FRAMES]);
    return best / 255;
  };
  const out: DrumSteps = { kick: [], snare: [] };
  beatMs.forEach((t, b) => {
    const next = b + 1 < beatMs.length ? beatMs[b + 1] : t + (t - (beatMs[b - 1] ?? 0));
    // each step's window is centred on it: a hit counts for the nearest 16th
    for (let s = 0; s < 4; s++) {
      const from = Math.max(0, Math.floor(((t + ((next - t) * (s - 0.5)) / 4) / 1000) * env.fps));
      const to = Math.max(
        from + 1,
        Math.floor(((t + ((next - t) * (s + 0.5)) / 4) / 1000) * env.fps)
      );
      out.kick.push(rise(kick, from, to));
      out.snare.push(rise(snare, from, to));
    }
  });
  return out;
}

/** Block starts: 0, then every BLOCK_BEATS from the first downbeat, and the beat count. */
export function blockBoundaries(firstBar: number, beats: number): number[] {
  const out = [0];
  const first = ((firstBar % BLOCK_BEATS) + BLOCK_BEATS) % BLOCK_BEATS;
  for (let b = first || BLOCK_BEATS; b < beats; b += BLOCK_BEATS) out.push(b);
  if (beats > 0) out.push(beats);
  return out;
}

/**
 * Calm / build / drop per beat. 4-bar blocks whose energy and bass are both
 * near the song's loud level are drops; the 8 bars leading into a drop are its
 * build-up. `firstBar` = beat index of the grid's first downbeat.
 */
export function detectStructure(
  features: BeatFeatures,
  firstBar = 0,
  stems: StemBeats | null = null
): SongStructure {
  // drops are found in the mix; the stems confirm them and find the builds
  const { loud, bass } = features;
  const beats = loud.length;
  const energy = loud.map((l, i) => (l + bass[i]) / 2);
  const boundaries = blockBoundaries(firstBar, beats);
  const kind: SectionKind[] = new Array(beats).fill("calm");
  const gap: boolean[] = new Array(beats).fill(false);
  if (beats === 0)
    return { loud, bass, energy, kind, gap, boundaries, firstBar, stems: stems ?? undefined };

  const lowE = percentile(energy, 0.1);
  const highE = percentile(energy, 0.9);
  const lowB = percentile(bass, 0.1);
  const highB = percentile(bass, 0.9);
  const sections = boundaries.slice(0, -1).map((start, i) => ({
    start,
    end: boundaries[i + 1],
    energy: mean(energy, start, boundaries[i + 1]),
    bass: mean(bass, start, boundaries[i + 1])
  }));
  const isDrop = (s: (typeof sections)[number], level: number) =>
    s.energy >= lowE + level * (highE - lowE) && s.bass >= lowB + 0.55 * (highB - lowB);
  // with stems a drop needs drums: a bassline under a verse or a vocal breakdown is
  // loud in the mix but no drop. Only a low bar: big-room kicks often land in the
  // bass stem, leaving little in the drums.
  const fullBand = (s: (typeof sections)[number]) =>
    !stems ||
    Math.max(
      mean(stems.kick, s.start, s.end),
      mean(stems.snare, s.start, s.end),
      mean(stems.hat, s.start, s.end)
    ) >= DROP_DRUMS_ON;
  let drops = sections.filter((s) => isDrop(s, 0.7) && fullBand(s));
  // a song without clear contrast still gets its fullest parts as drops
  if (!drops.length) drops = sections.filter((s) => isDrop(s, 0.45) && fullBand(s));
  for (const s of drops) kind.fill("drop", s.start, s.end);

  // move every drop start to the bar (±16 beats) where the bass rises most
  for (let b = 1; b < beats; b++) {
    if (kind[b] !== "drop" || kind[b - 1] === "drop") continue;
    let best = b;
    let bestRise = -Infinity;
    for (let c = b - DROP_SEARCH_BEATS; c <= b + DROP_SEARCH_BEATS; c += 4) {
      if (c < 4 || c + 4 > beats) continue;
      const rise = mean(bass, c, Math.min(beats, c + 8)) - mean(bass, Math.max(0, c - 8), c);
      if (rise > bestRise) {
        bestRise = rise;
        best = c;
      }
    }
    if (best < b) kind.fill("drop", best, b);
    else if (best > b) kind.fill("calm", b, best);
    b = Math.max(b, best);
  }

  // move every drop end to the bar (±16 beats) where the bass falls most
  for (let e = beats - 1; e > 0; e--) {
    if (kind[e] === "drop" || kind[e - 1] !== "drop") continue;
    let best = e;
    let bestFall = -Infinity;
    for (let c = e - DROP_SEARCH_BEATS; c <= e + DROP_SEARCH_BEATS; c += 4) {
      if (c < 8 || c + 4 > beats) continue;
      const fall = mean(bass, Math.max(0, c - 8), c) - mean(bass, c, Math.min(beats, c + 8));
      if (fall > bestFall) {
        bestFall = fall;
        best = c;
      }
    }
    if (best > e) kind.fill("drop", e, best);
    else if (best < e) kind.fill("calm", best, e);
    e = Math.min(e, best);
  }

  // a short dip between two drop parts (a fill, a 4-bar break) belongs to the drop
  for (let b = 0; b < beats; ) {
    let e = b;
    while (e < beats && kind[e] === kind[b]) e++;
    if (kind[b] !== "drop" && b > 0 && e < beats && e - b <= MAX_DIP_BEATS) kind.fill("drop", b, e);
    b = e;
  }

  // drops too short to be one
  for (let b = 0; b < beats; ) {
    let e = b;
    while (e < beats && kind[e] === kind[b]) e++;
    if (kind[b] === "drop" && e - b < MIN_DROP_BEATS) kind.fill("calm", b, e);
    b = e;
  }

  // build-up: the 8 bars before each drop (drop starts are on bars, so is this)
  for (let d = 1; d < beats; d++) {
    if (kind[d] !== "drop" || kind[d - 1] === "drop") continue;
    let prevDropEnd = d - 1;
    while (prevDropEnd >= 0 && kind[prevDropEnd] !== "drop") prevDropEnd--;
    kind.fill("build", Math.max(prevDropEnd + 1, d - buildBeats(d)), d);
  }

  // breaks inside drops: beats far quieter than their drop
  for (let b = 0; b < beats; ) {
    if (kind[b] !== "drop") {
      b++;
      continue;
    }
    let e = b;
    while (e < beats && kind[e] === "drop") e++;
    const level = mean(energy, b, e);
    for (let i = b; i < e; i++) gap[i] = energy[i] < level - GAP_DROP;
    b = e;
  }
  // a break is a short accent; a longer dip (a vocal break in the drop) keeps the drop's look
  for (let b = 0; b < beats; ) {
    if (!gap[b]) {
      b++;
      continue;
    }
    let e = b;
    while (e < beats && gap[e]) e++;
    if (e - b > MAX_BREAK_BEATS) gap.fill(false, b, e);
    b = e;
  }
  return { loud, bass, energy, kind, gap, boundaries, firstBar, stems: stems ?? undefined };

  /**
   * Beats of the build before the drop at `d`. With stems: the bars where the kick
   * or the bass is out while snare or hats play (a snare roll, a hi-hat build),
   * one odd bar allowed. Otherwise, or when the stems show none: 8 bars, but with
   * stems only when the energy rises over them (no riser over a flat intro).
   */
  function buildBeats(d: number): number {
    if (!stems) return BUILD_BEATS;
    const buildBar = (from: number, to: number) =>
      (mean(stems.kick, from, to) < BUILD_OUT || mean(stems.bass, from, to) < BUILD_OUT) &&
      Math.max(mean(stems.snare, from, to), mean(stems.hat, from, to)) > BUILD_DRUMS_ON;
    let b = d;
    let odd = 0;
    while (d - b < BUILD_MAX_BEATS && b >= 4) {
      if (!buildBar(b - 4, b)) {
        // one bar that doesn't fit (a bass hit in the roll) only counts if more follow
        if (odd || b - 8 < 0 || !buildBar(b - 8, b - 4)) break;
        odd++;
      }
      b -= 4;
    }
    if (d - b >= BUILD_MIN_BEATS) return d - b;
    const from = Math.max(0, d - BUILD_BEATS);
    const half = from + (d - from) / 2;
    return mean(energy, half, d) - mean(energy, from, half) >= BUILD_RISE ? BUILD_BEATS : 0;
  }
}
