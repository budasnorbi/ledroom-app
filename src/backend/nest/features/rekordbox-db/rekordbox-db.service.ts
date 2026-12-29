import type sqlite3 from "@journeyapps/sqlcipher";
import { Injectable } from "@nestjs/common";
import { TRPCError } from "@trpc/server";
import fs from "fs";
import path from "path";
import { detailWaveform, PWV3_RATE, toPeaks } from "../rekordbox-analysis-parser/anlz-waveform";
import { phraseAnalysis } from "../rekordbox-analysis-parser/anlz-phrases";
import { RekordboxAnalysisService } from "../rekordbox-analysis-parser/rekordbox-analysis.service";
import {
  DEFAULT_FIRST_FRAME,
  encoderDelayMs,
  firstFrame,
  hasEncoderDelay,
  type FirstFrame
} from "./encoder-delay";
import { mapInBatches, RekordboxRepository } from "./rekordbox-db.repository";
import { masterDbPath, shareDir } from "./rekordbox-paths";
import { DjmdContent } from "./table.types";

/** `image://` URL for a local file, served by the protocol handler in `src/backend/index.ts`. */
/** A file as an app protocol URL, each path part encoded (names with %, # or ? stay intact). */
export const toFileUrl = (scheme: "audio" | "image", filePath: string) =>
  `${scheme}:///${filePath.split(/[\\/]/).map(encodeURIComponent).join("/")}`;
const toImageUrl = (filePath: string) => toFileUrl("image", filePath);

/**
 * Read only the 4-byte Xing/Info tag slot of the first audio frame, skipping leading ID3v2 tags.
 * Avoids loading the whole song (the ID3 tag alone can hold megabytes of artwork).
 */
const readXingTag = async (filePath: string): Promise<{ tag: string; frame: FirstFrame }> => {
  const file = await fs.promises.open(filePath, "r");
  try {
    // some files have several ID3 tags in a row: decoders skip them all
    let audioStart = 0;
    for (;;) {
      const head = Buffer.alloc(10);
      await file.read(head, 0, head.length, audioStart);
      if (head.toString("ascii", 0, 3) !== "ID3") break;
      // tag size (synchsafe) + its 10 byte header, + a 10 byte footer when flagged (ID3v2.4)
      audioStart +=
        (((head[6] & 0x7f) << 21) |
          ((head[7] & 0x7f) << 14) |
          ((head[8] & 0x7f) << 7) |
          (head[9] & 0x7f)) +
        10 +
        (head[3] === 4 && head[5] & 0x10 ? 10 : 0);
    }
    // where the tag is depends on the frame: MPEG version, mono / stereo, CRC
    const header = Buffer.alloc(4);
    await file.read(header, 0, header.length, audioStart);
    const frame = firstFrame(header) ?? DEFAULT_FIRST_FRAME;
    const tag = Buffer.alloc(4);
    await file.read(tag, 0, tag.length, audioStart + frame.tagOffset);
    return { tag: tag.toString("ascii"), frame };
  } finally {
    await file.close();
  }
};

const getEncoderDelayMs = async (filePath: string, content: DjmdContent): Promise<number> => {
  if (!hasEncoderDelay(filePath, content.FileType)) return 0;

  const { tag, frame } = await readXingTag(filePath);
  // the sample rate from the DB instead of the frame header
  return encoderDelayMs(
    tag === "Info" || tag === "Xing",
    frame.samplesPerFrame,
    content.SampleRate ?? 44100
  );
};

/**
 * Hot cue slot (0 = A … 7 = H) of each djmdCue `Kind`. rekordbox skips Kind 4:
 * A-C are 1-3 and D-H are 5-9 (checked on a rekordbox 7.2 collection).
 */
export const HOT_CUE_SLOT_BY_KIND: Record<number, number> = {
  1: 0,
  2: 1,
  3: 2,
  5: 3,
  6: 4,
  7: 5,
  8: 6,
  9: 7
};
const HOT_CUE_LABELS = "ABCDEFGH";

/** Columns of a preview waveform: sharp on a wide (HiDPI) player, small to send. */
const WAVEFORM_COLUMNS = 1600;
/** Waveforms kept in memory (a few KB each): flipping back to a track is instant. */
const WAVEFORM_CACHE_SIZE = 300;

export interface PreviewWaveform {
  /** 0-1 per column, evenly over the song. */
  peaks: number[];
  /** The song's length (s) as rekordbox analysed it. */
  durationS: number;
}

@Injectable()
export class RekordboxDBService {
  private waveforms = new Map<string, PreviewWaveform | null>();

  constructor(private rekordboxRepository: RekordboxRepository) {}

  /**
   * rekordbox's own waveform of a track (its .EXT analysis file), so the preview
   * draws at once instead of decoding the whole song. Null when not analysed.
   */
  async getPreviewWaveform(id: DjmdContent["ID"]): Promise<PreviewWaveform | null> {
    if (this.waveforms.has(id)) {
      const cached = this.waveforms.get(id)!;
      this.waveforms.delete(id); // most recently used goes last
      this.waveforms.set(id, cached);
      return cached;
    }
    const song = await this.rekordboxRepository.getSong(id);
    if (!song) throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
    let waveform: PreviewWaveform | null = null;
    if (song.AnalysisDataPath) {
      const extPath = path.join(shareDir(), song.AnalysisDataPath.replace(/\.DAT$/i, ".EXT"));
      try {
        const heights = detailWaveform(await fs.promises.readFile(extPath));
        if (heights) {
          waveform = {
            peaks: toPeaks(heights, WAVEFORM_COLUMNS),
            durationS: heights.length / PWV3_RATE
          };
        }
      } catch {
        // no .EXT (older analysis): the player decodes the audio instead
      }
    }
    this.waveforms.set(id, waveform);
    if (this.waveforms.size > WAVEFORM_CACHE_SIZE) {
      this.waveforms.delete(this.waveforms.keys().next().value!);
    }
    return waveform;
  }

  async getSongDetails(id: DjmdContent["ID"]) {
    try {
      const song = await this.rekordboxRepository.getSong(id);

      if (!song) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
      }

      if (!song.AnalysisDataPath) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Not analysed yet: analyse this song in rekordbox"
        });
      }

      // BEAT GRID

      const beatGridDataPath = path.join(shareDir(), song.AnalysisDataPath);

      const beatGridFile = await fs.promises.readFile(beatGridDataPath);

      if (!beatGridFile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Beat grid not found" });
      }

      const beatGrid = RekordboxAnalysisService.datParser(beatGridFile);

      if (!beatGrid) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "rekordbox found no beats in this song: set its beat grid there"
        });
      }

      const encoderDelayMs = await getEncoderDelayMs(song.FolderPath, song);

      // rekordbox's phrases (Intro, Up, Chorus, ...) live in the .EXT file next to the .DAT
      const ext = beatGridDataPath.replace(/\.DAT$/i, ".EXT");
      const phrases = await fs.promises.readFile(ext).then(phraseAnalysis, () => null);

      return {
        ...song,
        url: toFileUrl("audio", song.FolderPath),
        beatGrid,
        encoderDelayMs,
        phrases
      };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: (error as Error).message,
        cause: error
      });
    }
  }

  /** Every collection track with names resolved, file and artwork as app URLs. */
  async getLibrary() {
    const share = shareDir();
    return mapInBatches(await this.rekordboxRepository.getLibraryRows(), (row) => ({
      ...row,
      BPM: row.BPM !== null ? row.BPM / 100 : null,
      url: toFileUrl("audio", row.FolderPath),
      imageUrl: row.ImagePath ? toImageUrl(path.join(share, row.ImagePath)) : null
    }));
  }

  getAnalysedIds() {
    return this.rekordboxRepository.getAnalysedIds();
  }

  /** The database file, for backups. */
  get databasePath() {
    return masterDbPath();
  }

  /** After the rekordbox folder changed: drop the old connection and what was read through it. */
  reopen() {
    this.waveforms.clear();
    return this.rekordboxRepository.reopen();
  }

  withOwnConnection<T>(fn: (db: sqlite3.Database) => Promise<T>) {
    return this.rekordboxRepository.withOwnConnection<T>(fn);
  }

  getPlaylistMembers(names: string[]) {
    return this.rekordboxRepository.getPlaylistMembers(names);
  }

  /** rekordbox's playlists with their track ids in playlist order (empty ones left out). */
  async getPlaylists() {
    const byId = new Map<string, { id: string; name: string; songIds: string[] }>();
    for (const row of await this.rekordboxRepository.getPlaylistTrackRows()) {
      const list = byId.get(row.ID) ?? { id: row.ID, name: row.Name, songIds: [] };
      list.songIds.push(row.ContentID);
      byId.set(row.ID, list);
    }
    return [...byId.values()];
  }

  /**
   * Hot cue times (s, rekordbox's own time: no encoder delay, fine for lengths) of
   * every track, by track id.
   */
  async getAllHotCueTimes(): Promise<Map<string, { kind: number; timeS: number }[]>> {
    const byTrack = new Map<string, { kind: number; timeS: number }[]>();
    for (const r of await this.rekordboxRepository.getAllHotCueRows()) {
      let cues = byTrack.get(r.ContentID);
      if (!cues) byTrack.set(r.ContentID, (cues = []));
      cues.push({ kind: r.Kind, timeS: r.InMsec / 1000 });
    }
    return byTrack;
  }

  /**
   * A track's hot cues A-H on the decoded audio's time: rekordbox counts MP3 time
   * with the encoder delay, the browser's decoder drops it (same shift as the beat grid).
   */
  async getHotCues(id: DjmdContent["ID"]) {
    const [song, rows] = await Promise.all([
      this.rekordboxRepository.getSong(id),
      this.rekordboxRepository.getCueRows(id)
    ]);
    if (!song) throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
    let delayMs = 0;
    try {
      delayMs = await getEncoderDelayMs(song.FolderPath, song);
    } catch {
      // file unreadable: the cues stay on rekordbox's time
    }
    const bySlot = new Map<
      number,
      { slot: number; label: string; timeS: number; comment: string | null }
    >();
    for (const row of rows) {
      const slot = HOT_CUE_SLOT_BY_KIND[row.Kind];
      if (slot === undefined || bySlot.has(slot)) continue;
      bySlot.set(slot, {
        slot,
        label: HOT_CUE_LABELS[slot],
        timeS: Math.max(0, (row.InMsec - delayMs) / 1000),
        comment: row.Comment || null
      });
    }
    return [...bySlot.values()].sort((a, b) => a.slot - b.slot);
  }

  async getSongsList() {
    try {
      // Artwork is served lazily through the `image://` protocol. Inlining it as base64 here read
      // every file synchronously (blocking the main process) and made the list payload huge.
      const share = shareDir();
      return await mapInBatches(await this.rekordboxRepository.getSongsList(), (song) => ({
        ...song,
        ImagePath: song.ImagePath ? toImageUrl(path.join(share, song.ImagePath)) : null
      }));
    } catch (error) {
      // keep the reason (e.g. SQLITE_CANTOPEN: no master.db there): the UI shows it
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: (error as Error).message,
        cause: error
      });
    }
  }
}
