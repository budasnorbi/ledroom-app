import { Injectable } from "@nestjs/common";
import fs from "fs";
import path from "path";
import z from "zod";
import { analysisDir, writeFileAtomic } from "./data-dir";

export const SectionMarkSchema = z.object({
  beat: z.number().int().min(0),
  kind: z.enum(["intro", "calm", "build", "drop", "break", "outro"])
});

/**
 * A song's sections marked by hand (the reference the detection is scored
 * against), plus the audio levels the detection ran on, so tools/section-score.ts
 * can rerun the detection without the app.
 */
export const SongMarksSchema = z.object({
  songId: z.string(),
  title: z.string(),
  marks: z.array(SectionMarkSchema),
  /** The beat grid (ms, region time) and per-beat loudness / bass of the mix. */
  features: z
    .object({
      beatMs: z.array(z.number()),
      loud: z.array(z.number()),
      bass: z.array(z.number()),
      firstBar: z.number().int().min(0)
    })
    .optional()
});
export type SongMarks = z.infer<typeof SongMarksSchema>;

/**
 * Reads and writes the marks in `analysis-import/marks/<rekordbox song id>.json`
 * in the working directory (or LEDROOM_MARKS_DIR).
 */
@Injectable()
export class SongMarksService {
  // a getter: the analysis folder can change in Settings while the app runs
  private get dir() {
    return process.env.LEDROOM_MARKS_DIR ?? path.join(analysisDir(), "marks");
  }

  private file(songId: string): string | null {
    return /^\d+$/.test(songId) ? path.join(this.dir, `${songId}.json`) : null;
  }

  /** The song's marks, or null when none were saved (or the file is broken). */
  find(songId: string): SongMarks | null {
    const file = this.file(songId);
    if (!file) return null;
    try {
      const parsed = SongMarksSchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /** Saves the song's marks; no marks left removes the file. */
  save(marks: SongMarks): void {
    const file = this.file(marks.songId);
    if (!file) throw new Error(`Bad song id: ${marks.songId}`);
    if (!marks.marks.length) {
      fs.rmSync(file, { force: true });
      return;
    }
    fs.mkdirSync(this.dir, { recursive: true });
    const sorted = { ...marks, marks: [...marks.marks].sort((a, b) => a.beat - b.beat) };
    writeFileAtomic(file, JSON.stringify(sorted));
  }
}
