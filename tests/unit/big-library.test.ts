import { RekordboxRepository } from "@backend/nest/features/rekordbox-db/rekordbox-db.repository";
import { RekordboxDBService } from "@backend/nest/features/rekordbox-db/rekordbox-db.service";
import { SetBuilderService } from "@backend/nest/features/set-builder/set-builder.service";
import sqlite3 from "@journeyapps/sqlcipher";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { longestBlock } from "../longest-block";

const KEY = "ab".repeat(32);
const TRACKS = 20_000;
const ODD_TITLE = 'Say "Ä" \\ 100 %\nagain';

/** A collection of 20,000 tracks and 500 playlists of 200, read while the lights play. */
describe("a big rekordbox library", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-big-library-"));
  const repo = new RekordboxRepository();
  const rekordbox = new RekordboxDBService(repo);

  beforeAll(async () => {
    const file = path.join(dir, "master.db");
    const db = await new Promise<sqlite3.Database>((res, rej) => {
      const d = new sqlite3.Database(file, (e) => (e ? rej(e) : res(d)));
    });
    const upTo = (n: number) =>
      `WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < ${n})`;
    await new Promise<void>((res, rej) =>
      db.exec(
        `PRAGMA cipher_compatibility = 4; PRAGMA key = '${KEY}';
         CREATE TABLE djmdArtist (ID TEXT PRIMARY KEY, Name TEXT);
         CREATE TABLE djmdGenre (ID TEXT PRIMARY KEY, Name TEXT);
         CREATE TABLE djmdLabel (ID TEXT PRIMARY KEY, Name TEXT);
         CREATE TABLE djmdKey (ID TEXT PRIMARY KEY, ScaleName TEXT);
         CREATE TABLE djmdContent (
           ID TEXT PRIMARY KEY, Title TEXT, ArtistID TEXT, ImagePath TEXT, GenreID TEXT,
           LabelID TEXT, KeyID TEXT, BPM INTEGER, Commnt TEXT, Length INTEGER, Rating INTEGER,
           FolderPath TEXT, rb_local_deleted INTEGER
         );
         CREATE TABLE djmdPlaylist (
           ID TEXT PRIMARY KEY, Name TEXT, ParentID TEXT, Attribute INTEGER, rb_local_deleted INTEGER
         );
         CREATE TABLE djmdSongPlaylist (
           PlaylistID TEXT, ContentID TEXT, TrackNo INTEGER, rb_local_deleted INTEGER
         );
         CREATE TABLE djmdCue (ContentID TEXT, Kind INT, InMsec INT, rb_local_deleted INT);
         INSERT INTO djmdArtist VALUES ('1', 'Artist');
         INSERT INTO djmdKey VALUES ('1', 'Am');
         ${upTo(TRACKS)} INSERT INTO djmdContent SELECT i, 'Song ' || i, i % 2, '/art/' || i, NULL,
           NULL, i % 2, 12800, 'Energy 7', 300, 0, 'D:/Music/Song ' || i || '.mp3', 0 FROM c;
         ${upTo(500)} INSERT INTO djmdPlaylist SELECT i, 'List ' || i, 'root', 0, 0 FROM c;
         ${upTo(100_000)} INSERT INTO djmdSongPlaylist SELECT i % 500 + 1, i % ${TRACKS} + 1, -i, 0 FROM c;
         ${upTo(100_000)} INSERT INTO djmdCue SELECT i % ${TRACKS} + 1, i % 3 + 1, i, 0 FROM c;`,
        (e) => (e ? rej(e) : res())
      )
    );
    await new Promise<void>((res, rej) =>
      db.run("UPDATE djmdContent SET Title = ? WHERE ID = '2'", [ODD_TITLE], (e) =>
        e ? rej(e) : res()
      )
    );
    await new Promise<void>((res) => db.close(() => res()));
    vi.stubEnv("LEDROOM_REKORDBOX_DB", file);
    vi.stubEnv("MAIN_VITE_REKORDBOX_DB_DECRYPT_KEY", KEY);
  }, 60_000);

  afterAll(async () => {
    await repo.onModuleDestroy();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("is read whole: every track, any title, playlists in their order", async () => {
    const songs = await rekordbox.getSongsList();
    expect(songs).toHaveLength(TRACKS);
    expect(songs.find((s) => s.ID === "2")).toMatchObject({ Title: ODD_TITLE, Artist: null });
    const library = await rekordbox.getLibrary();
    expect(library).toHaveLength(TRACKS);
    expect(library.find((t) => t.ID === "3")).toMatchObject({
      Artist: "Artist",
      Genre: null,
      BPM: 128,
      KeyName: "Am"
    });
    const playlists = await rekordbox.getPlaylists();
    expect(playlists).toHaveLength(500);
    // TrackNo runs backwards
    const first = playlists.find((p) => p.id === "1")!.songIds;
    expect(first).toHaveLength(200);
    expect(first.slice(0, 2)).toEqual(["1", "19501"]);
  });

  it("does not stop the lights while it is read again for a new song on a deck", async () => {
    const setBuilder = new SetBuilderService(rekordbox);
    await setBuilder.refresh();
    const blocks: number[] = [];
    for (let i = 0; i < 3; i++)
      blocks.push(
        await longestBlock(() =>
          Promise.all([
            setBuilder.refresh(),
            rekordbox.getSongsList(),
            rekordbox.getPlaylists(),
            repo.getSong("none").catch(() => null)
          ])
        )
      );
    expect(Math.min(...blocks)).toBeLessThan(100);
  }, 30_000);
});
