import type { Region as LedRegion, Rgb } from "@backend/nest/features/led/led.types";
import { labelsFromStructure, MarkKind, marksFromLabels, type SectionMark } from "./section-score";
import type { SongStructure } from "./song-structure";
import { generatedColors } from "./show-generator";
import { DEFAULT_WLED_EFFECT, effectWithDefaults } from "./wled-fxdata";

/**
 * A draft show: one region per phrase, all Solid. The user sets the looks (and
 * fixes the cuts) by hand; the AI then learns from them (ai-refine.ts). Phrases
 * are the song's sections (the hand-made marks when there are any, else the
 * detected ones), longer ones cut every PHRASE_BEATS from the section start.
 */

/** Longest phrase (beats): 16 bars. */
export const PHRASE_BEATS = 64;
/** Sections shorter than this (beats) join the one before (a one-beat break is no phrase). */
const MIN_SECTION_BEATS = 4;

const LABELS: Record<MarkKind, string> = {
  intro: "Intro",
  calm: "Calm",
  build: "Build",
  drop: "Drop",
  break: "Break",
  outro: "Outro"
};

export interface DraftInput {
  songId: string;
  deviceId: string;
  durationMs: number;
  /** Song time (ms) of every beat of the grid. */
  beatMs: number[];
  structure: Pick<SongStructure, "kind" | "gap">;
  /** The sections marked by hand; empty or null: the detected ones. */
  marks?: SectionMark[] | null;
  /** Device catalog: effect names and fxdata by effect id. */
  effects: string[];
  fxdata: string[];
  /** The song's main color: every region plays it (on black, see generatedColors). */
  color: Rgb;
}

/** Phrases as [start, end) beats with their section kind. */
export function draftPhrases(
  beats: number,
  structure: Pick<SongStructure, "kind" | "gap">,
  marks?: SectionMark[] | null
): { start: number; end: number; kind: MarkKind }[] {
  if (!beats) return [];
  const starts = (
    marks?.length
      ? [...marks].sort((a, b) => a.beat - b.beat)
      : marksFromLabels(labelsFromStructure(structure).slice(0, beats))
  ).filter((m) => m.beat >= 0 && m.beat < beats);
  // the song starts with its intro until the first mark
  if (!starts.length || starts[0].beat > 0) starts.unshift({ beat: 0, kind: "intro" });

  const sections: { start: number; end: number; kind: MarkKind }[] = [];
  starts.forEach((m, i) => {
    const end = starts[i + 1]?.beat ?? beats;
    if (end <= m.beat) return;
    const last = sections[sections.length - 1];
    if (last && end - m.beat < MIN_SECTION_BEATS) last.end = end;
    else sections.push({ start: m.beat, end, kind: m.kind });
  });

  const out: { start: number; end: number; kind: MarkKind }[] = [];
  for (const s of sections) {
    for (let from = s.start; from < s.end; from += PHRASE_BEATS) {
      const to = Math.min(s.end, from + PHRASE_BEATS);
      // a short tail joins the phrase before it
      if (to - from < MIN_SECTION_BEATS && out.length && out[out.length - 1].kind === s.kind)
        out[out.length - 1].end = to;
      else out.push({ start: from, end: to, kind: s.kind });
    }
  }
  return out;
}

/** The draft's regions (empty without a beat grid or without the Solid effect). */
export function draftShow(input: DraftInput): LedRegion[] {
  const { songId, deviceId, durationMs, beatMs, effects, fxdata } = input;
  const beats = Math.min(beatMs.length, input.structure.kind.length);
  const solid = effects.indexOf("Solid");
  if (!beats || solid < 0) return [];
  const col = generatedColors(input.color);
  const timeOf = (beat: number) => (beat < beats ? beatMs[beat] : durationMs);
  return draftPhrases(beats, input.structure, input.marks).flatMap(({ start, end, kind }) => {
    const startMs = timeOf(start);
    const endMs = Math.min(durationMs, timeOf(end));
    if (endMs <= startMs) return [];
    return [
      {
        id: crypto.randomUUID(),
        songId,
        label: LABELS[kind],
        startMs,
        endMs,
        deviceId,
        segId: 0,
        allStrips: true,
        effect: {
          ...effectWithDefaults(fxdata[solid], solid, { ...DEFAULT_WLED_EFFECT, col }),
          bri: 255
        }
      }
    ];
  });
}
