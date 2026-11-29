import { SONGS_LIST_SQL } from "@backend/nest/features/rekordbox-db/rekordbox-db.repository";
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
        ImagePath VARCHAR(255), rb_local_deleted TINYINT(1) DEFAULT 0
      );
      INSERT INTO djmdArtist VALUES ('a1', 'Daft Punk');
      INSERT INTO djmdContent VALUES ('1', 'Around the World', 'a1', '/art/1.jpg', 0);
      INSERT INTO djmdContent VALUES ('2', 'No Artist', NULL, NULL, 0);
      INSERT INTO djmdContent VALUES ('3', 'Artist Gone', 'missing', NULL, 0);
      INSERT INTO djmdContent VALUES ('4', 'Removed From Collection', 'a1', NULL, 1);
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

  it("leaves out tracks removed from the collection", async () => {
    const songs = SongsListSchema.parse(await all(SONGS_LIST_SQL));
    expect(songs.map((s) => s.ID)).toEqual(["1", "2", "3"]);
  });
});
