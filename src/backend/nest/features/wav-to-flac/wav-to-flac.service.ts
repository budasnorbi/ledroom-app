import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { dialog } from "electron";
import fs from "fs";
import path from "path";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { backupRekordbox, rekordboxRunning } from "../set-builder/rekordbox-sync.service";
import { convertToFlac } from "./flac";
import { readWavSongs, switchToFlac, type WavSong } from "./rekordbox-switch";

export interface WavResult {
  path: string;
  /** Null when it worked. */
  error: string | null;
  /** The energy now in the FLAC's comment; null: Mixed In Key has not rated the WAV. */
  energy: number | null;
  /** How many dB the FLAC is quieter than the WAV, 0 for nearly every song. */
  loweredDb: number;
  /** Whether its rekordbox entry now plays the FLAC. */
  inRekordbox: boolean;
}

const slashes = (file: string) => file.replaceAll("\\", "/");

/** Converts WAV songs to FLAC, which rekordbox can read an energy tag from. The WAVs stay. */
@Injectable()
export class WavToFlacService implements OnModuleDestroy {
  private readonly logger = new Logger(WavToFlacService.name);
  /** The conversion under way: one at a time. */
  private running: Promise<unknown> | null = null;
  private readonly quit = new AbortController();

  constructor(private readonly rekordbox: RekordboxDBService) {}

  /**
   * Quitting stops a conversion (a long song's would outlast CLOSE_TIMEOUT_MS, and the services
   * after this one would not close), but waits for an entry being switched in rekordbox.
   */
  async onModuleDestroy() {
    this.quit.abort();
    await this.running;
  }

  /** The WAV songs in rekordbox whose file is there. */
  async list(): Promise<WavSong[]> {
    return (await this.rekordbox.withOwnConnection(readWavSongs)).filter((s) =>
      fs.existsSync(s.path)
    );
  }

  /** WAV files that are not in rekordbox yet. */
  async pick(): Promise<string[]> {
    const { filePaths } = await dialog.showOpenDialog({
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "WAV", extensions: ["wav"] }]
    });
    return filePaths.map(slashes);
  }

  async convert(paths: string[]): Promise<WavResult[]> {
    if (this.running) throw new Error("Songs are being converted already");
    const run = this.convertAll(paths);
    this.running = run.catch(() => undefined);
    try {
      return await run;
    } finally {
      this.running = null;
    }
  }

  private async convertAll(paths: string[]): Promise<WavResult[]> {
    const songs = new Map(
      (await this.rekordbox.withOwnConnection(readWavSongs)).map((s) => [s.path.toLowerCase(), s])
    );
    const results: WavResult[] = [];
    let backup: Promise<string> | null = null;
    for (const wav of new Set(paths.map(slashes))) {
      const song = songs.get(wav.toLowerCase());
      const result: WavResult = {
        path: wav,
        error: null,
        energy: null,
        loweredDb: 0,
        inRekordbox: false
      };
      results.push(result);
      try {
        if (this.quit.signal.aborted) throw new Error("LEDroom is closing");
        const { energy, loweredDb } = await this.convertOne(wav, song, () => {
          backup ??= backupRekordbox(this.rekordbox.databasePath);
          return backup;
        });
        result.energy = energy;
        result.loweredDb = loweredDb;
        result.inRekordbox = !!song;
      } catch (error) {
        result.error = (error as Error).message;
        this.logger.warn(`${wav} not converted: ${result.error}`);
      }
    }
    return results;
  }

  private async convertOne(wav: string, song: WavSong | undefined, backup: () => Promise<string>) {
    const assertClosed = async () => {
      if (song && (await rekordboxRunning())) throw new Error("Close rekordbox first");
    };
    await assertClosed();
    const flac = wav.replace(/\.wav$/i, ".flac");
    if (fs.existsSync(flac)) throw new Error("A FLAC with this name is already there");
    const part = `${flac}.part`;
    try {
      const converted = await convertToFlac(
        wav,
        part,
        song && { title: song.title, artist: song.artist },
        this.quit.signal
      );
      await fs.promises.rename(part, flac);
      if (song) {
        try {
          const backupDir = await backup();
          await assertClosed(); // converting took a while
          await this.rekordbox.withOwnConnection((db) =>
            switchToFlac(
              db,
              song,
              { path: flac, ...converted },
              // beside the database, not the configured folder: a test copy must not reach the real files
              path.join(path.dirname(this.rekordbox.databasePath), "share"),
              backupDir
            )
          );
        } catch (error) {
          await fs.promises.rm(flac, { force: true }); // ours: made just now
          throw error;
        }
      }
      return converted;
    } finally {
      // retried (only with recursive): the other of two stopped readers may still have it open
      await fs.promises.rm(part, { force: true, recursive: true, maxRetries: 5 });
    }
  }
}
