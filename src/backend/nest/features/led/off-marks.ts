import type { Region } from "./led.types";

/**
 * A moment the DJ marked as feeling off while a show played (the M key): the song time
 * and what was on air then, with the show generator's reason for each region, so the
 * rule behind it can be fixed without asking which region was meant.
 */
export interface OffMark {
  /** When the mark was made (ISO). */
  at: string;
  /** Song time (ms) heard when the key went down. */
  ms: number;
  regions: {
    id: string;
    label: string;
    /** 1-based, as the editor shows it. */
    layer: number;
    effect?: string;
    /** Why the show generator made the region (tools/show-gen reasons), when it did. */
    why?: string;
  }[];
}

/** appData key: marks by song id. */
export const OFF_MARKS_KEY = "offMarks";

/** The mark for song time `ms`: the visible regions on air then, lowest layer first. */
export function offMarkOf(
  regions: Region[],
  ms: number,
  why: Record<string, string>,
  at = new Date().toISOString()
): OffMark {
  return {
    at,
    ms: Math.round(ms),
    regions: regions
      .filter((r) => !r.hidden && r.startMs <= ms && ms < r.endMs)
      .sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0))
      .map((r) => ({
        id: r.id,
        label: r.label,
        layer: (r.layer ?? 0) + 1,
        effect: r.effect.fxName?.replace(/^Fest /, ""),
        why: why[r.id] ?? (r.parentId ? why[r.parentId] : undefined)
      }))
  };
}

/** The song's marks as a note to paste for Claude, one block per mark. */
export function offMarksText(songId: string, songTitle: string, marks: OffMark[]): string {
  // m:ss.t, rounded to tenths first so 59.99 s reads 1:00.0 (as formatSongTime)
  const time = (ms: number) => {
    const tenths = Math.round(ms / 100);
    return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
  };
  const blocks = marks.map((m) => {
    const lines = m.regions.map(
      (r) =>
        `- layer ${r.layer} · region ${r.id} "${r.label}"${r.effect ? ` · ${r.effect}` : ""}` +
        (r.why ? `\n  Generator: ${r.why}` : "")
    );
    return `Off at ${time(m.ms)}\n${lines.join("\n") || "- nothing on air"}`;
  });
  return [`LEDroom off marks · song ${songId} "${songTitle}"`, ...blocks].join("\n\n");
}
