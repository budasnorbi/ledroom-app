/**
 * Step 1 of the show generator: a song's music as the app sees it, run under
 * Electron as Node (the rekordbox library needs Electron's native modules).
 * Writes beats, the app's structure detection, rekordbox's phrases and the cues.
 * Usage: analyse.cjs <songId> <out.json> <timeline.db>
 *        analyse.cjs --list <timeline.db>   prints the ids of every song rekordbox has analysed
 */
import { FoldersSchema, setSavedFolders } from "../../src/backend/nest/features/app-config/folders";
import { SqliteTimelineRepository } from "../../src/backend/nest/features/led/timeline.sqlite";
import { RekordboxRepository } from "../../src/backend/nest/features/rekordbox-db/rekordbox-db.repository";
import { RekordboxDBService } from "../../src/backend/nest/features/rekordbox-db/rekordbox-db.service";
import { beatFeatures, detectStructure } from "../../src/frontend/utils/song-structure";
import { execFileSync } from "child_process";
import fs from "fs";

/** Sample rate the audio is decoded at for the structure detection. */
const RATE = 22050;

async function main() {
  const [id, out, timelineDb = out] = process.argv.slice(2);
  // the rekordbox folder picked in the app
  const folders = SqliteTimelineRepository.tryOpen(timelineDb)?.getAppData("folders");
  setSavedFolders(FoldersSchema.safeParse(folders).data ?? {});
  const repo = new RekordboxRepository();
  if (id === "--list") {
    console.log(JSON.stringify(await new RekordboxDBService(repo).getAnalysedIds()));
    process.exit(0);
  }
  const song = await new RekordboxDBService(repo).getSongDetails(id);
  // every step after this cuts the song by them; said now, not after minutes of analysis
  if (!song.phrases?.phrases.length)
    throw new Error(`"${song.Title}" has no phrases: analyse it in rekordbox with Phrase on`);
  const [names] = await repo.withOwnConnection(
    (db) =>
      new Promise<{ Artist: string | null; KeyName: string | null }[]>((res, rej) =>
        db.all(
          `SELECT a.Name AS Artist, k.ScaleName AS KeyName FROM djmdContent c
           LEFT JOIN djmdArtist a ON a.ID = c.ArtistID LEFT JOIN djmdKey k ON k.ID = c.KeyID
           WHERE c.ID = ?`,
          [id],
          (err, rows) => (err ? rej(err) : res(rows as never))
        )
      )
  );
  const cues = await repo.withOwnConnection(
    (db) =>
      new Promise<{ Kind: number; InMsec: number; Comment: string | null }[]>((res, rej) =>
        db.all(
          `SELECT Kind, InMsec, Comment FROM djmdCue
           WHERE ContentID = ? AND rb_local_deleted = 0 AND InMsec IS NOT NULL ORDER BY InMsec`,
          [id],
          (err, rows) => (err ? rej(err) : res(rows as never))
        )
      )
  );
  const beatMs = song.beatGrid.beats.map((b) => b.offsetMs - song.encoderDelayMs);
  const pcm = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", song.FolderPath, "-f", "f32le", "-ac", "2", "-ar", String(RATE), "-"],
    { windowsHide: true, maxBuffer: 1 << 30 }
  );
  const all = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
  // the stem split divides by the loudness: it would end in "cannot convert float NaN to integer"
  if (!all.some((v) => v !== 0))
    throw new Error(`"${song.Title}" is silent: nothing to make a show from`);
  const n = all.length / 2;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = all[2 * i];
    right[i] = all[2 * i + 1];
  }
  const firstBar = Math.max(
    0,
    song.beatGrid.beats.findIndex((b) => b.beatWithinBar === 1)
  );
  const structure = detectStructure(beatFeatures([left, right], RATE, beatMs), firstBar);
  const { size, mtimeMs } = fs.statSync(song.FolderPath);
  fs.writeFileSync(
    out,
    JSON.stringify({
      id,
      title: song.Title,
      artist: names?.Artist ?? null,
      key: names?.KeyName ?? null,
      path: song.FolderPath,
      audio: { size, mtimeMs },
      decodedS: n / RATE,
      encoderDelayMs: song.encoderDelayMs,
      firstBar,
      bpm: song.beatGrid.bpm,
      beats: song.beatGrid.beats.map((b, i) => ({ ms: beatMs[i], bar: b.beatWithinBar })),
      structure,
      phrases: song.phrases,
      cues
    })
  );
  process.exit(0);
}

main().catch((e: Error) => {
  console.error(`Error: ${e.message}`); // how LEDroom finds the reason in a run's output
  process.exit(1);
});
