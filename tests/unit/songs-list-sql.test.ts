import {
  LIBRARY_SQL,
  SONGS_LIST_SQL
} from "@backend/nest/features/rekordbox-db/rekordbox-db.repository";
import { SongsListSchema } from "@backend/nest/features/rekordbox-db/table.types";
import sqlite3 from "@journeyapps/sqlcipher";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** The song list query against a small database with rekordbox's columns. */
describe("SONGS_LIST_SQL (the library for the song pickers)", () => {
  let db: sqlite3.Database;
  const run = (sql: string) =>
    new Promise<void>((res, rej) => db.exec(sql, (err) => (err ? rej(err) : res())));
  const all = (sql: string) =>
    new Promise<unknown[]>((res, rej) => db.all(sql, (err, rows) => (err ? rej(err) : res(rows))));

  beforeAll(async () => {
    db = await new Promise<sqlite3.Database>((res, rej) => {
      const opened = new sqlite3.Database(":memory:", (err) => (err ? rej(err) : res(opened)));
    });
    await run(`
      CREATE TABLE djmdArtist (ID VARCHAR(255) PRIMARY KEY, Name VARCHAR(255));
      CREATE TABLE djmdContent (
        ID VARCHAR(255) PRIMARY KEY, Title VARCHAR(255), ArtistID VARCHAR(255),
        ImagePath VARCHAR(255), rb_local_deleted TINYINT(1) DEFAULT 0, FolderPath VARCHAR(255),
        GenreID VARCHAR(255), LabelID VARCHAR(255), KeyID VARCHAR(255), BPM INTEGER,
        Commnt TEXT, Length INTEGER, Rating INTEGER
      );
      CREATE TABLE djmdGenre (ID VARCHAR(255), Name VARCHAR(255));
      CREATE TABLE djmdLabel (ID VARCHAR(255), Name VARCHAR(255));
      CREATE TABLE djmdKey (ID VARCHAR(255), ScaleName VARCHAR(255));
      INSERT INTO djmdArtist VALUES ('a1', 'Daft Punk');
      INSERT INTO djmdContent (ID, Title, ArtistID, ImagePath, rb_local_deleted, FolderPath) VALUES
        ('1', 'Around the World', 'a1', '/art/1.jpg', 0, '/Users/dj/Music/a.mp3'),
        ('2', 'No Artist', NULL, NULL, 0, 'D:/Music/b.flac'),
        ('3', 'Artist Gone', 'missing', NULL, 0, '/Users/dj/Music/Artist: Song.mp3'),
        ('4', 'Removed From Collection', 'a1', NULL, 1, '/Users/dj/Music/d.mp3'),
        ('5', '$A7:v1:9WsmpRwiFLC3iszpIpMFJQ==:mi7c', NULL, NULL, 0, 'spotify:track:129zR3hX9D2BYXOMtk2jaT');
    `);
  });

  afterAll(() => new Promise<void>((res) => db.close(() => res())));

  it("lists each track with its artist's name, in the shape the app expects", async () => {
    const songs = SongsListSchema.parse(await all(SONGS_LIST_SQL));
    expect(songs.find((s) => s.ID === "1")).toEqual({
      ID: "1",
      Title: "Around the World",
      ImagePath: "/art/1.jpg",
      Artist: "Daft Punk"
    });
  });

  it("keeps tracks without an artist (or whose artist row is gone)", async () => {
    const songs = SongsListSchema.parse(await all(SONGS_LIST_SQL));
    expect(songs.filter((s) => s.Artist === null).map((s) => s.ID)).toEqual(["2", "3"]);
  });

  it("leaves out tracks removed from the collection, and streaming tracks (no file)", async () => {
    const songs = SongsListSchema.parse(await all(SONGS_LIST_SQL));
    expect(songs.map((s) => s.ID)).toEqual(["1", "2", "3"]);
  });

  it("gives the set builder / guest catalog the same local files only", async () => {
    const rows = (await all(LIBRARY_SQL)) as { ID: string }[];
    expect(rows.map((r) => r.ID)).toEqual(["1", "2", "3"]);
  });
});
