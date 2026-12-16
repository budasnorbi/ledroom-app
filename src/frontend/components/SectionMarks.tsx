import { useQuery, useMutation } from "@tanstack/react-query";
import { LucideFlag } from "lucide-react";
import { queryClient, trpc } from "@render/utils/trpc";
import { FC, useEffect, useMemo, useRef } from "react";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { Button } from "./ui/button";
import { isTypingTarget } from "../utils/shortcut-target";
import {
  describeScore,
  labelsFromMarks,
  labelsFromStructure,
  MARK_KINDS,
  MarkKind,
  scoreSong,
  SectionMark
} from "../utils/section-score";
import { useSongStructure } from "../utils/use-song-structure";

/** Key per section kind while marking (1 = intro … 6 = outro); 0 removes the nearest mark. */
const KEYS: Record<string, MarkKind> = Object.fromEntries(
  MARK_KINDS.map((kind, i) => [`Digit${i + 1}`, kind])
);
/** Taps during playback come this late (ms, reaction time); the mark goes that much earlier. */
const REACTION_MS = 100;
/** Marks are saved this long (ms) after the last change. */
const SAVE_DELAY_MS = 800;

/** Color token per section kind, shared with the minimap's marks row. */
export const MARK_COLOR_TOKEN: Record<MarkKind, string> = {
  intro: "--muted-foreground",
  calm: "--muted-foreground",
  build: "--warning",
  drop: "--primary",
  break: "--destructive",
  outro: "--muted-foreground"
};

/** Index of the beat nearest to `ms` in sorted beat times. */
function nearestBeat(beatMs: number[], ms: number): number {
  let lo = 0;
  let hi = beatMs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beatMs[mid] < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && ms - beatMs[lo - 1] < beatMs[lo] - ms ? lo - 1 : lo;
}

/** Adds a mark (replacing one on the same beat), or removes the mark nearest to `beat`. */
export function editMarks(
  marks: SectionMark[],
  beat: number,
  kind: MarkKind | null
): SectionMark[] {
  if (kind) {
    return [...marks.filter((m) => m.beat !== beat), { beat, kind }].sort(
      (a, b) => a.beat - b.beat
    );
  }
  if (!marks.length) return marks;
  const nearest = marks.reduce((a, b) =>
    Math.abs(b.beat - beat) < Math.abs(a.beat - beat) ? b : a
  );
  return marks.filter((m) => m !== nearest);
}

/**
 * Marking mode: mark where the song's sections really start, as the reference
 * the detection is scored against (section-score.ts, tools/section-score.ts)
 * and the section kinds the show log records (show-log.ts). Marking is on while
 * the store holds marks; another song starts with it off.
 */
export function useSectionMarking(songId: string): {
  ready: boolean;
  on: boolean;
  toggle: () => void;
} {
  const marks = useWavesurferStore((s) => s.sectionMarks);
  const setMarks = useWavesurferStore((s) => s.setSectionMarks);
  const saved = useQuery(trpc.songMarks.queryOptions({ songId }, { staleTime: Infinity }));
  useEffect(() => () => setMarks(null), [songId, setMarks]);
  return {
    ready: saved.isFetched,
    on: marks !== null,
    toggle: () => setMarks(marks !== null ? null : (saved.data?.marks ?? []))
  };
}

/** Turns marking mode on and off. */
export const SectionMarksButton: FC<{ songId: string }> = ({ songId }) => {
  const marking = useSectionMarking(songId);
  return (
    <Button
      variant={marking.on ? "secondary" : "outline"}
      size="sm"
      disabled={!marking.ready}
      aria-pressed={marking.on}
      onClick={marking.toggle}
      title="Tap where sections really start: the detection is scored and the show log uses them"
    >
      <LucideFlag /> {marking.on ? "Stop marking" : "Mark sections"}
    </Button>
  );
};

/**
 * While marking: keys 1–6 mark a section start at the playhead, 0 removes the
 * nearest mark; the marks show in the minimap's top row and are saved with the
 * song's audio levels. Shows the keys and the score against the detection.
 */
export const SectionMarksPanel: FC<{ songId: string; title: string }> = ({ songId, title }) => {
  const marks = useWavesurferStore((s) => s.sectionMarks);
  const setMarks = useWavesurferStore((s) => s.setSectionMarks);
  const save = useMutation(trpc.saveSongMarks.mutationOptions());
  const structure = useSongStructure(songId);
  const beatMs = useWavesurferStore((s) => s.songEnergy?.beatMs);
  const on = marks !== null;

  // save after changes, with the audio levels, so the score can be rerun outside the app
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The save waiting for SAVE_DELAY_MS (null: nothing to save). */
  const flush = useRef<(() => void) | null>(null);
  const latest = useRef({ structure, beatMs });
  latest.current = { structure, beatMs };
  const changeMarks = (next: SectionMark[]) => {
    setMarks(next);
    clearTimeout(pending.current);
    flush.current = () => {
      flush.current = null;
      const { structure: s, beatMs: grid } = latest.current;
      const data = {
        songId,
        title,
        marks: next,
        features:
          s && grid
            ? { beatMs: grid, loud: s.loud, bass: s.bass, firstBar: s.firstBar ?? 0 }
            : undefined
      };
      save.mutate(data, {
        onSuccess: () => queryClient.setQueryData(trpc.songMarks.queryKey({ songId }), data)
      });
    };
    pending.current = setTimeout(() => flush.current?.(), SAVE_DELAY_MS);
  };

  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const kind = KEYS[e.code];
      if (!kind && e.code !== "Digit0") return;
      const { ws, sectionMarks, songEnergy } = useWavesurferStore.getState();
      if (!ws || !sectionMarks || !songEnergy?.beatMs.length) return;
      e.preventDefault();
      const ms = ws.getCurrentTime() * 1000 - (ws.isPlaying() ? REACTION_MS : 0);
      changeMarks(editMarks(sectionMarks, nearestBeat(songEnergy.beatMs, ms), kind ?? null));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // a pending save still goes out when the song changes
  useEffect(
    () => () => {
      clearTimeout(pending.current);
      flush.current?.();
    },
    [songId]
  );

  const score = useMemo(() => {
    if (!marks?.length || !structure) return null;
    const detected = labelsFromStructure(structure);
    return describeScore(scoreSong(labelsFromMarks(marks, detected.length), detected));
  }, [marks, structure]);

  if (!on) return null;
  return (
    <div className="flex flex-wrap items-baseline px-3 pb-2 text-xs gap-x-4 gap-y-0.5 text-muted-foreground">
      <span>
        Mark at the playhead:{" "}
        {MARK_KINDS.map((k, i) => (
          <span key={k} className="mr-2">
            <kbd className="px-1 border rounded">{i + 1}</kbd> {k}
          </span>
        ))}
        <kbd className="px-1 border rounded">0</kbd> remove nearest
      </span>
      {score ? (
        <span className="text-foreground" data-section-score>
          {score.join(" · ")}
        </span>
      ) : (
        <span>{marks.length ? "Analysing…" : "No marks yet"}</span>
      )}
    </div>
  );
};
