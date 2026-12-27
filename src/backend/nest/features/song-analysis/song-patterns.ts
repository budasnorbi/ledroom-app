import { app } from "electron";
import fs from "fs";
import os from "os";
import path from "path";

/** Step (ms) of the values handed to the editor. */
export const PATTERN_STEP_MS = 20;
/** A stem this far (dB) under the song's loudest is only bleed from the others. */
const SILENT_DB = -25;
/** Weaker hits are bleed or ghost notes. */
const MIN_HIT = 0.35;
/** A hit's light is gone after this long (ms). */
const HIT_MS = 180;
/** A line that moves less than this (semitones) does not fill the whole range. */
const MIN_SPAN = 5;

/** What the show generator's analysis measured (tools/show-gen/music_facts.py); older ones lack some. */
export interface SongFacts {
  voice?: { stepMs: number; level: number[] };
  sound?: { stepMs: number; level: number[] };
  /** How bright the lead sounds per beat. */
  melody?: (number | null)[];
  notes?: { stepMs: number } & Record<"lead" | "bass" | "voice", (number | null)[]>;
  /** Strength per 16th note. */
  hits?: Partial<Record<"kick" | "hat" | "bass" | "lead" | "snare", number[]>>;
  gridOffsetMs?: number;
  stemDb?: Partial<Record<"vocals" | "drums" | "bass" | "other", number>>;
}

export interface StoredPatterns {
  /** Beat times (ms) the analysis was made on. */
  beats: number[];
  facts: SongFacts;
}

/** One sound's course over a region, 0..1 every PATTERN_STEP_MS. */
export interface MusicPattern {
  id: string;
  label: string;
  /** "level": up with the sound, never before it. "height": up and down with the notes. */
  kind: "level" | "height";
  values: number[];
}

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null; // not there, or cut off: as if not analysed
  }
};

/** The song's analysis: from the app's data, else what an older generator run left in its work folder. */
export function readPatterns(songId: string): StoredPatterns | null {
  const name = path.basename(songId);
  const kept = readJson(
    path.join(app.getPath("userData"), "song-patterns", `${name}.json`)
  ) as StoredPatterns | null;
  if (kept?.beats?.length && kept.facts) return kept;
  const work = path.join(os.tmpdir(), "ledroom-show-gen", name);
  const deep = readJson(path.join(work, "deep.json")) as { facts?: SongFacts } | null;
  const song = readJson(path.join(work, "song.json")) as { beats?: { ms: number }[] } | null;
  if (!deep?.facts || !song?.beats?.length) return null;
  return { beats: song.beats.map((b) => b.ms), facts: deep.facts };
}

/** Whether the analysis is one with the played notes in it. */
export const isComplete = (stored: StoredPatterns | null) => !!stored?.facts.notes;

const deviation = (v: number[]) => {
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
};

/** What plays between two song times, what moves most first; silent or flat sounds are left out. */
export function patternsIn(
  { beats, facts }: StoredPatterns,
  startMs: number,
  endMs: number
): MusicPattern[] {
  const count = Math.floor((endMs - startMs) / PATTERN_STEP_MS) + 1;
  const times = Array.from({ length: count }, (_, i) => startMs + i * PATTERN_STEP_MS);
  const heard = (stem: "vocals" | "drums" | "bass" | "other") =>
    (facts.stemDb?.[stem] ?? 0) >= SILENT_DB;

  const level = (curve?: { stepMs: number; level: number[] }) =>
    curve && times.map((t) => curve.level[Math.round(t / curve.stepMs)] ?? 0);

  /** Notes to 0..1 between the region's lowest and highest; a rest holds the note before it. */
  const height = (notes: (number | null)[], minSpan: number) => {
    const known = notes.filter((n): n is number => n !== null).sort((a, b) => a - b);
    if (known.length < notes.length / 4) return undefined;
    // a stray note must not squeeze the line
    let low = known[Math.floor(known.length * 0.03)];
    let high = known[Math.ceil(known.length * 0.97) - 1];
    const missing = minSpan - (high - low);
    if (missing > 0) {
      low -= missing / 2;
      high += missing / 2;
    }
    let last = notes.find((n) => n !== null)!;
    return notes.map((n) => {
      last = n ?? last;
      return Math.max(0, Math.min(1, (last - low) / (high - low)));
    });
  };
  const line = (stem: "lead" | "bass" | "voice") => {
    const { notes } = facts;
    return (
      notes &&
      height(
        times.map((t) => notes[stem][Math.round(t / notes.stepMs)] ?? null),
        MIN_SPAN
      )
    );
  };
  const tone = () => {
    let b = 0;
    const { melody } = facts;
    return (
      melody &&
      height(
        times.map((t) => {
          while (b + 1 < beats.length && beats[b + 1] <= t) b++;
          return melody[b] ?? null;
        }),
        0.2
      )
    );
  };

  const pulses = (strengths?: number[]) => {
    if (!strengths) return undefined;
    const values = new Array<number>(count).fill(0);
    const lastGap = beats.length > 1 ? beats[beats.length - 1] - beats[beats.length - 2] : 500;
    strengths.forEach((strength, i) => {
      if (strength < MIN_HIT) return;
      const beat = Math.floor(i / 4);
      if (beat >= beats.length) return;
      const gap = beat + 1 < beats.length ? beats[beat + 1] - beats[beat] : lastGap;
      const at = beats[beat] + ((i % 4) / 4) * gap + (facts.gridOffsetMs ?? 0);
      if (at + HIT_MS < startMs || at > endMs) return;
      // rounded up: light on the hit, not before it
      const first = Math.max(0, Math.ceil((at - startMs) / PATTERN_STEP_MS));
      for (let k = first; k < count && times[k] - at < HIT_MS; k++)
        values[k] = Math.max(values[k], strength * (1 - (times[k] - at) / HIT_MS));
    });
    return values;
  };

  const all: [string, string, MusicPattern["kind"], boolean, number[] | undefined][] = [
    ["voice", "Voice", "level", heard("vocals"), level(facts.voice)],
    ["voice-line", "Sung melody", "height", heard("vocals"), line("voice")],
    ["lead-line", "Lead melody", "height", heard("other"), line("lead")],
    ["lead-tone", "Lead, dark to bright", "height", heard("other"), tone()],
    ["lead-hits", "Lead notes", "level", heard("other"), pulses(facts.hits?.lead)],
    ["bass-line", "Bass line", "height", heard("bass"), line("bass")],
    ["bass-hits", "Bass notes", "level", heard("bass"), pulses(facts.hits?.bass)],
    ["kick", "Kick", "level", heard("drums"), pulses(facts.hits?.kick)],
    ["hat", "Hi-hat", "level", heard("drums"), pulses(facts.hits?.hat)],
    ["sound", "Loudness without drums and voice", "level", true, level(facts.sound)]
  ];
  return all
    .filter((p): p is typeof p & { 4: number[] } => p[3] && !!p[4])
    .map(([id, label, kind, , values]) => ({ id, label, kind, values, moves: deviation(values) }))
    .filter((p) => p.moves > 0.05)
    .sort((a, b) => b.moves - a.moves)
    .map(({ moves: _, ...pattern }) => ({
      ...pattern,
      values: pattern.values.map((v) => Math.round(v * 100) / 100)
    }));
}
