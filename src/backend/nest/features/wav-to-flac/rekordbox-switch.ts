import type sqlite3 from "@journeyapps/sqlcipher";
import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { all, get, now, run } from "../set-builder/rekordbox-playlists";

/** djmdContent.FileType of a FLAC. */
const FLAC = 5;

export interface WavSong {
  id: string;
  title: string | null;
  artist: string | null;
  /** As rekordbox writes it: forward slashes. */
  path: string;
}

/** The WAV songs in the collection; rekordbox's own sampler sounds are not songs. */
export const readWavSongs = (db: sqlite3.Database) =>
  all<WavSong>(
    db,
    `SELECT c.ID AS id, c.Title AS title, a.Name AS artist, c.FolderPath AS path
       FROM djmdContent c LEFT JOIN djmdArtist a ON a.ID = c.ArtistID
      WHERE c.rb_local_deleted = 0 AND c.FolderPath LIKE '%.wav'
        AND c.FolderPath NOT LIKE '%/rekordbox/Sampler/%'
      ORDER BY c.Title COLLATE NOCASE`
  );

/**
 * An analysis file (ANLZ) with the song's file name in its path tag (PPTH) replaced;
 * the beat grid, cues and waveforms stay byte for byte.
 */
export function renameInAnalysis(file: Buffer, from: string, to: string): Buffer {
  if (file.toString("latin1", 0, 4) !== "PMAI") throw new Error("Not a rekordbox analysis file");
  for (let at = file.readUInt32BE(4); at + 16 <= file.length;) {
    const length = file.readUInt32BE(at + 8);
    if (file.toString("latin1", at, at + 4) === "PPTH") {
      const textAt = at + file.readUInt32BE(at + 4);
      const old = Buffer.from(file.subarray(textAt, at + length))
        .swap16()
        .toString("utf16le");
      // `to` already: a switch before this one was cut off by a power cut
      const name = [from, to].find((n) => old.endsWith(`/${n}\0`));
      if (!name) throw new Error("The analysis file is of another song");
      const text = Buffer.from(old.slice(0, -name.length - 1) + to + "\0", "utf16le").swap16();
      const head = Buffer.from(file.subarray(at, textAt));
      head.writeUInt32BE(head.length + text.length, 8);
      head.writeUInt32BE(text.length, 12);
      const out = Buffer.concat([file.subarray(0, at), head, text, file.subarray(at + length)]);
      out.writeUInt32BE(out.length, 8);
      return out;
    }
    if (length < 12) break; // not a tag
    at += length;
  }
  throw new Error("The analysis file names no song");
}

/** Writes a file whole or not at all: a full disk or a power cut must not cost the beat grid. */
async function replaceFile(file: string, data: Buffer): Promise<void> {
  const tmp = `${file}.tmp`;
  try {
    await fs.promises.writeFile(tmp, data, { flush: true });
    await fs.promises.rename(tmp, file);
  } catch (error) {
    await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Points a WAV song's entry in rekordbox at its FLAC. The entry stays the same one, so its
 * beat grid, hot cues, playlists, history and LEDroom show all stay with it. Only while
 * rekordbox is closed. All or nothing: a failure puts the analysis files back.
 * `shareDir` holds the analysis files, `backupDir` gets a copy of them first.
 */
export async function switchToFlac(
  db: sqlite3.Database,
  song: WavSong,
  flac: { path: string; bitDepth: number; energy: number | null },
  shareDir: string,
  backupDir: string
): Promise<void> {
  const stat = await fs.promises.stat(flac.path, { bigint: true });
  const flacPath = flac.path.replaceAll("\\", "/");
  const replaced: { file: string; old: Buffer }[] = [];
  await run(db, "BEGIN IMMEDIATE");
  try {
    const counter = await get<{ int_1: number }>(
      db,
      "SELECT int_1 FROM agentRegistry WHERE registry_id = 'localUpdateCount'"
    );
    if (typeof counter?.int_1 !== "number")
      throw new Error("Not a rekordbox library (no localUpdateCount)");
    let usn = counter.int_1;
    const t = now();

    const row = await get<{ FolderPath: string; AnalysisDataPath: string | null }>(
      db,
      "SELECT FolderPath, AnalysisDataPath FROM djmdContent WHERE ID = ? AND rb_local_deleted = 0",
      [song.id]
    );
    if (row?.FolderPath !== song.path) throw new Error("The song changed in rekordbox meanwhile");
    if (
      await get(
        db,
        "SELECT 1 FROM djmdContent WHERE rb_local_deleted = 0 AND FolderPath = ? COLLATE NOCASE",
        [flacPath]
      )
    )
      throw new Error("The FLAC is already a song of its own in rekordbox");

    const files = await all<{ ID: string; Path: string }>(
      db,
      `SELECT ID, Path FROM contentFile
        WHERE ContentID = ? AND rb_local_deleted = 0 AND Path LIKE '/PIONEER/USBANLZ/%'`,
      [song.id]
    );
    if (row.AnalysisDataPath && !files.some((f) => f.Path === row.AnalysisDataPath))
      throw new Error("rekordbox does not list the song's beat grid file");

    await run(
      db,
      `UPDATE djmdContent SET FolderPath = ?, FileNameL = ?, FileType = ?, BitRate = 0, BitDepth = ?,
         FileSize = ?, rb_file_id = ?, Commnt = CASE WHEN COALESCE(Commnt, '') = '' THEN ? ELSE Commnt END,
         rb_local_usn = ?, updated_at = ? WHERE ID = ?`,
      [
        flacPath,
        path.posix.basename(flacPath),
        FLAC,
        flac.bitDepth,
        Number(stat.size),
        String(stat.ino), // text in rekordbox too: past 2^53
        flac.energy === null ? "" : String(flac.energy),
        ++usn,
        t,
        song.id
      ]
    );
    for (const { ID, Path } of files) {
      if (Path.endsWith(".3EX")) continue; // not in the ANLZ tag format: left as it is
      const file = path.join(shareDir, Path);
      const old = await fs.promises.readFile(file);
      const renamed = renameInAnalysis(
        old,
        path.posix.basename(song.path),
        path.posix.basename(flacPath)
      );
      const copy = path.join(backupDir, "share", Path);
      await fs.promises.mkdir(path.dirname(copy), { recursive: true });
      await fs.promises.writeFile(copy, old);
      await replaceFile(file, renamed);
      replaced.push({ file, old });
      await run(
        db,
        "UPDATE contentFile SET Hash = ?, Size = ?, rb_local_usn = ?, updated_at = ? WHERE ID = ?",
        [createHash("md5").update(renamed).digest("hex"), renamed.length, ++usn, t, ID]
      );
    }
    await run(db, "UPDATE agentRegistry SET int_1 = ? WHERE registry_id = 'localUpdateCount'", [
      usn
    ]);
    await run(db, "COMMIT");
  } catch (error) {
    await run(db, "ROLLBACK").catch(() => undefined);
    // one that can't be put back is whole still, only its song name is the FLAC's
    for (const { file, old } of replaced) await replaceFile(file, old).catch(() => undefined);
    throw error;
  }
}
