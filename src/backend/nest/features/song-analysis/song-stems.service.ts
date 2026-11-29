import { Injectable } from "@nestjs/common";
import fs from "fs";
import path from "path";
import { analysisDir } from "./data-dir";

/**
 * Stem envelopes of a song (tools/stems/stem_envelopes.py: Demucs stems kept as
 * level envelopes): per lane FPS values a second, one byte each, 0 = floorDb
 * dBFS or quieter, 255 = 0 dBFS, base64. Lanes: kick, snare, hat (drum bands),
 * level (all drums), bass, other, vocals.
 */
export interface SongStems {
  fps: number;
  floorDb: number;
  stems: Record<string, Record<string, string>>;
}

/**
 * Reads the stem envelopes from `analysis-import/stems/<rekordbox song id>.json`
 * in the working directory (or LEDROOM_STEMS_DIR).
 */
@Injectable()
export class SongStemsService {
  private readonly dir = process.env.LEDROOM_STEMS_DIR ?? path.join(analysisDir(), "stems");

  /** The song's stem envelopes, or null when it was not split (yet). */
  find(songId: string): SongStems | null {
    if (!/^\d+$/.test(songId)) return null;
    try {
      const data = JSON.parse(
        fs.readFileSync(path.join(this.dir, `${songId}.json`), "utf8")
      ) as SongStems;
      return data.fps && data.stems ? data : null;
    } catch {
      return null;
    }
  }
}
