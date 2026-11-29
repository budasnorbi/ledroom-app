import { Injectable } from "@nestjs/common";
import fs from "fs";
import path from "path";
import {
  EnvelopeFileSchema,
  songAudio,
  type EnvelopeFile,
  type SongAudio
} from "../led/audio-signals";
import { analysisDir } from "./data-dir";
import { SongStemsService } from "./song-stems.service";

/** Songs whose signals are kept in memory (the strips get them many times a second). */
const CACHE_SIZE = 8;

/**
 * A song's audio signals (audio-signals.ts): its stem envelopes plus its mix
 * bands, which the renderer computes from the decoded audio (mix-bands.ts) and
 * saves in `analysis-import/audio/<rekordbox song id>.json` (or LEDROOM_AUDIO_DIR).
 */
@Injectable()
export class SongAudioService {
  private readonly dir = process.env.LEDROOM_AUDIO_DIR ?? path.join(analysisDir(), "audio");
  private readonly cache = new Map<string, SongAudio>();

  constructor(private readonly stems: SongStemsService) {}

  private file(songId: string): string | null {
    return /^\d+$/.test(songId) ? path.join(this.dir, `${songId}.json`) : null;
  }

  /** The song's mix bands, or null when they were not computed (yet). */
  findMix(songId: string): EnvelopeFile | null {
    const file = this.file(songId);
    if (!file) return null;
    try {
      const parsed = EnvelopeFileSchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  saveMix(songId: string, bands: EnvelopeFile): void {
    const file = this.file(songId);
    if (!file) throw new Error(`Bad song id: ${songId}`);
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(bands));
    this.cache.delete(songId);
  }

  /** The song's signals (empty when it has neither stems nor mix bands). */
  signals(songId: string): SongAudio {
    const hit = this.cache.get(songId);
    if (hit) return hit;
    const audio = songAudio(this.stems.find(songId), this.findMix(songId));
    this.cache.set(songId, audio);
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
    return audio;
  }
}
