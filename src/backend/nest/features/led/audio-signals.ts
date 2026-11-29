import z from "zod";

/**
 * Audio signals regions react to: level envelopes of a song, precomputed from its
 * stems (tools/stems/stem_envelopes.py) and from its mix (mix-bands.ts), AUDIO_FPS
 * values a second. Shared by the backend (streamed to the strips ahead of time,
 * see wled.stream.ts) and the renderer (preview), so both show the same levels.
 */

export const AUDIO_SIGNALS = [
  "kick",
  "snare",
  "hat",
  "drums",
  "bass",
  "vocals",
  "other",
  "low",
  "mid",
  "high"
] as const;
export const AudioSignalSchema = z.enum(AUDIO_SIGNALS);
export type AudioSignal = z.infer<typeof AudioSignalSchema>;

export const AUDIO_SIGNAL_LABELS: Record<AudioSignal, string> = {
  kick: "Kick",
  snare: "Snare",
  hat: "Hi-hat",
  drums: "Drums",
  bass: "Bass",
  vocals: "Vocals",
  other: "Melody",
  low: "Lows",
  mid: "Mids",
  high: "Highs"
};

/** Envelope frames a second (stems and mix bands alike). */
export const AUDIO_FPS = 100;
/** Level range (dB) below a lane's loud level that maps to 0..1. */
export const AUDIO_RANGE_DB = 30;

/**
 * Level envelopes as stored (stem files and mix band files): per lane `fps`
 * bytes a second, 0 = floorDb dBFS or quieter, 255 = 0 dBFS, base64.
 */
export const EnvelopeFileSchema = z.object({
  fps: z.number().positive(),
  floorDb: z.number().negative(),
  stems: z.record(z.string(), z.record(z.string(), z.string()))
});
export type EnvelopeFile = z.infer<typeof EnvelopeFileSchema>;

/** Where each signal comes from in the stem file, then in the mix band file. */
const SOURCES: Record<AudioSignal, [string, string][]> = {
  kick: [
    ["drums", "kick"],
    ["mix", "low"]
  ],
  snare: [
    ["drums", "snare"],
    ["mix", "mid"]
  ],
  hat: [
    ["drums", "hat"],
    ["mix", "high"]
  ],
  drums: [
    ["drums", "level"],
    ["mix", "low"]
  ],
  bass: [
    ["bass", "level"],
    ["mix", "low"]
  ],
  vocals: [
    ["vocals", "level"],
    ["mix", "mid"]
  ],
  other: [
    ["other", "level"],
    ["mix", "mid"]
  ],
  low: [["mix", "low"]],
  mid: [["mix", "mid"]],
  high: [["mix", "high"]]
};

/**
 * A song's signals as levels: per signal AUDIO_FPS bytes a second, 0..255 =
 * level 0..1, where 1 is the lane's loud level in this song (95th percentile)
 * and 0 is AUDIO_RANGE_DB below it.
 */
export type SongAudio = Partial<Record<AudioSignal, Uint8Array>>;

const decode = (b64: string): Uint8Array => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export const encodeLane = (bytes: Uint8Array): string => {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
};

/** Envelope bytes (dB) → levels relative to the lane's loud level, resampled to AUDIO_FPS. */
function levels(bytes: Uint8Array, fps: number, floorDb: number): Uint8Array {
  const sorted = Array.from(bytes).sort((a, b) => a - b);
  const top = sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))] ?? 0;
  const dbPerStep = -floorDb / 255;
  const frames = Math.round((bytes.length * AUDIO_FPS) / fps);
  const out = new Uint8Array(frames);
  for (let i = 0; i < frames; i++) {
    const v = bytes[Math.min(bytes.length - 1, Math.floor((i * fps) / AUDIO_FPS))];
    const level = 1 - ((top - v) * dbPerStep) / AUDIO_RANGE_DB;
    out[i] = Math.round(255 * Math.max(0, Math.min(1, level)));
  }
  return out;
}

/** A song's signals from its stem envelopes and mix bands (either may be missing). */
export function songAudio(...files: (EnvelopeFile | null | undefined)[]): SongAudio {
  const out: SongAudio = {};
  const cache = new Map<string, Uint8Array>();
  for (const signal of AUDIO_SIGNALS) {
    for (const [stem, field] of SOURCES[signal]) {
      const file = files.find((f) => f?.stems[stem]?.[field]);
      if (!file) continue;
      const key = `${stem}.${field}`;
      if (!cache.has(key))
        cache.set(key, levels(decode(file.stems[stem][field]), file.fps, file.floorDb));
      out[signal] = cache.get(key);
      break;
    }
  }
  return out;
}

/** Level (0..1) of a lane at song time `ms`, linear between frames; 0 outside the song. */
export function levelAt(lane: Uint8Array | undefined, ms: number): number {
  if (!lane?.length) return 0;
  const f = (ms * AUDIO_FPS) / 1000;
  if (f < 0 || f > lane.length - 1) return 0;
  const i = Math.floor(f);
  const a = lane[i];
  const b = lane[Math.min(lane.length - 1, i + 1)];
  return (a + (b - a) * (f - i)) / 255;
}

/** Longest look-back of a release (ms): older peaks have decayed by then. */
const MAX_RELEASE_LOOKBACK_MS = 1500;

/**
 * Level at `ms` with a release: a peak falls back exponentially with time
 * constant `releaseMs` instead of following the lane down (attack stays
 * instant). Computed from the lane's past, so the strip needs no state.
 */
export function releasedLevelAt(lane: Uint8Array | undefined, ms: number, releaseMs = 0): number {
  if (releaseMs <= 0) return levelAt(lane, ms);
  const steps = releaseSteps(releaseMs);
  const k = Math.exp(-RELEASE_STEP_MS / releaseMs);
  let y = 0;
  for (let i = steps; i >= 0; i--) y = Math.max(levelAt(lane, ms - i * RELEASE_STEP_MS), y * k);
  return y;
}

/** Look-back step of a release: one envelope frame. */
const RELEASE_STEP_MS = 1000 / AUDIO_FPS;
/** Frames a release with time constant `releaseMs` looks back. */
const releaseSteps = (releaseMs: number) =>
  Math.ceil(Math.min(MAX_RELEASE_LOOKBACK_MS, releaseMs * 5) / RELEASE_STEP_MS);

/** k^0 .. k^steps of a release, by its time constant. */
const decayPowers = new Map<number, Float64Array>();
function decays(releaseMs: number): Float64Array {
  let powers = decayPowers.get(releaseMs);
  if (!powers) {
    const k = Math.exp(-RELEASE_STEP_MS / releaseMs);
    powers = new Float64Array(releaseSteps(releaseMs) + 1);
    powers[0] = 1;
    for (let d = 1; d < powers.length; d++) powers[d] = powers[d - 1] * k;
    decayPowers.set(releaseMs, powers);
  }
  return powers;
}

/**
 * Levels (bytes 0..255) of a lane from `fromMs` on, `frames` frames `stepMs`
 * apart, with a release: what a strip plays over the next moments.
 */
export function levelWindow(
  lane: Uint8Array | undefined,
  fromMs: number,
  frames: number,
  stepMs: number,
  releaseMs = 0
): Uint8Array {
  const out = new Uint8Array(frames);
  if (releaseMs <= 0 || stepMs !== RELEASE_STEP_MS || !lane?.length) {
    for (let i = 0; i < frames; i++)
      out[i] = Math.round(255 * releasedLevelAt(lane, fromMs + i * stepMs, releaseMs));
    return out;
  }
  // Frames one look-back step apart share their look-backs: one pass over the samples
  // from `steps` before the first frame to the last frame, keeping the samples that can
  // still be a later frame's highest (a sliding window maximum), instead of a whole
  // look-back per frame. Same levels as releasedLevelAt().
  const steps = releaseSteps(releaseMs);
  const kp = decays(releaseMs);
  const total = steps + frames;
  const sample = new Float64Array(total);
  for (let n = 0; n < total; n++) sample[n] = levelAt(lane, fromMs + (n - steps) * stepMs);
  // candidate samples, oldest first, their level now falling from the first to the last
  const window = new Int32Array(total);
  let head = 0;
  let tail = 0;
  for (let n = 0; n < total; n++) {
    // an older sample decayed to at most this one's level never wins again
    while (tail > head && sample[window[tail - 1]] * kp[n - window[tail - 1]] <= sample[n]) tail--;
    window[tail++] = n;
    if (n < steps) continue;
    while (window[head] < n - steps) head++;
    out[n - steps] = Math.round(255 * sample[window[head]] * kp[n - window[head]]);
  }
  return out;
}

/** Brightness follow of a region: how much of its brightness the signal takes away. */
export const AudioBriSchema = z.object({
  signal: AudioSignalSchema,
  /** 0: brightness ignores the signal, 1: brightness is the signal's level. */
  amount: z.number().min(0).max(1),
  /** Brightness kept when the signal is silent (0..1). */
  floor: z.number().min(0).max(1)
});
export type AudioBri = z.infer<typeof AudioBriSchema>;

/**
 * Brightness factor (0..1) of a brightness follow at signal level `level`. The
 * firmware (festival_fx: audioBriFactor) computes the same.
 */
export const audioBriFactor = (
  level: number,
  { amount, floor }: Pick<AudioBri, "amount" | "floor">
) => floor + (1 - floor) * (1 - amount + amount * level);
