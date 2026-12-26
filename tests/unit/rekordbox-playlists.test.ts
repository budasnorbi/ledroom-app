import sqlite3 from "@journeyapps/sqlcipher";
import {
  readSyncFolder,
  SYNC_FOLDER,
  syncFolderMatches,
  writeSyncFolder,
  type SyncSet
} from "@backend/nest/features/set-builder/rekordbox-playlists";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** rekordbox's own table definitions (master.db, rekordbox 7), djmdContent cut down. */
const SCHEMA = `
CREATE TABLE agentRegistry (registry_id VARCHAR(255) PRIMARY KEY, id_1 VARCHAR(255), id_2 VARCHAR(255), int_1 BIGINT, int_2 BIGINT, str_1 VARCHAR(255), str_2 VARCHAR(255), date_1 DATETIME, date_2 DATETIME, text_1 TEXT, text_2 TEXT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL);
CREATE TABLE djmdPlaylist (ID VARCHAR(255) PRIMARY KEY, Seq INTEGER, Name VARCHAR(255), ImagePath VARCHAR(255), Attribute INTEGER, ParentID VARCHAR(255), SmartList TEXT, UUID VARCHAR(255), rb_data_status INTEGER DEFAULT 0, rb_local_data_status INTEGER DEFAULT 0, rb_local_deleted TINYINT(1) DEFAULT 0, rb_local_synced TINYINT(1) DEFAULT 0, usn BIGINT, rb_local_usn BIGINT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL);
CREATE TABLE djmdSongPlaylist (ID VARCHAR(255) PRIMARY KEY, PlaylistID VARCHAR(255), ContentID VARCHAR(255), TrackNo INTEGER, UUID VARCHAR(255), rb_data_status INTEGER DEFAULT 0, rb_local_data_status INTEGER DEFAULT 0, rb_local_deleted TINYINT(1) DEFAULT 0, rb_local_synced TINYINT(1) DEFAULT 0, usn BIGINT, rb_local_usn BIGINT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL);
CREATE TABLE djmdCloudFilterPlaylist (ID VARCHAR(255) PRIMARY KEY, PlaylistUUID VARCHAR(255), Seq INTEGER DEFAULT 0, ParentID VARCHAR(255), UUID VARCHAR(255), rb_data_status INTEGER DEFAULT 0, rb_local_data_status INTEGER DEFAULT 0, rb_local_deleted TINYINT(1) DEFAULT 0, rb_local_synced TINYINT(1) DEFAULT 0, usn BIGINT, rb_local_usn BIGINT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL);
CREATE TABLE djmdContent (ID VARCHAR(255) PRIMARY KEY, Title VARCHAR(255), rb_local_deleted TINYINT(1) DEFAULT 0);
INSERT INTO agentRegistry (registry_id, int_1, created_at, updated_at) VALUES ('localUpdateCount', 1000, 'x', 'x');
INSERT INTO djmdContent (ID, Title) VALUES ('a', 'A'), ('b', 'B'), ('c', 'C');
INSERT INTO djmdContent (ID, Title, rb_local_deleted) VALUES ('gone', 'Gone', 1);
INSERT INTO djmdPlaylist (ID, Seq, Name, Attribute, ParentID, UUID, rb_local_usn, created_at, updated_at)
  VALUES ('mine', 1, 'Warmup', 0, 'root', 'u-mine', 5, 'x', 'x');
INSERT INTO djmdSongPlaylist (ID, PlaylistID, ContentID, TrackNo, UUID, rb_local_usn, created_at, updated_at)
  VALUES ('s1', 'mine', 'a', 1, 'u-s1', 6, 'x', 'x');
`;

let db: sqlite3.Database;
const all = <T>(sql: string, params: unknown[] = []) =>
  new Promise<T[]>((res, rej) => db.all(sql, params, (e, r) => (e ? rej(e) : res(r as T[]))));
const counter = async () =>
  (
    await all<{ int_1: number }>(
      "SELECT int_1 FROM agentRegistry WHERE registry_id = 'localUpdateCount'"
    )
  )[0].int_1;
/** Everything outside the LedRoom Sets folder: must never change. */
const userRows = () =>
  all(
    `SELECT 'p', ID, Seq, Name, rb_local_usn FROM djmdPlaylist WHERE ID = 'mine'
     UNION ALL SELECT 's', ID, TrackNo, ContentID, rb_local_usn FROM djmdSongPlaylist WHERE PlaylistID = 'mine'`
  );

beforeEach(async () => {
  db = new sqlite3.Database(":memory:");
  await new Promise<void>((res, rej) => db.exec(SCHEMA, (e) => (e ? rej(e) : res())));
});
afterEach(() => db.close());

/** Syncs and feeds the playlist ids back, like the service does. */
async function sync(
  sets: Omit<SyncSet, "playlistId">[],
  ids: Record<string, string> = {},
  removed: string[] = []
) {
  const result = await writeSyncFolder(
    db,
    sets.map((s) => ({ ...s, playlistId: ids[s.id] ?? null })),
    removed
  );
  return { ...result, ids: { ...ids, ...result.playlistIds } };
}

describe("writeSyncFolder", () => {
  it("creates the folder and one playlist per set, written like rekordbox writes them", async () => {
    const before = await userRows();
    const { changed, ids } = await sync([
      { id: "s1", name: "Friday", trackIds: ["c", "a", "b"] },
      { id: "s2", name: "Empty", trackIds: [] }
    ]);
    expect(changed).toBe(true);

    const [folder] = await all<{ ID: string; Seq: number; Attribute: number; ParentID: string }>(
      "SELECT * FROM djmdPlaylist WHERE Name = ?",
      [SYNC_FOLDER]
    );
    expect(folder).toMatchObject({ Attribute: 1, ParentID: "root", Seq: 2 });
    const playlists = await all<{
      ID: string;
      Name: string;
      Seq: number;
      Attribute: number;
      UUID: string;
    }>("SELECT * FROM djmdPlaylist WHERE ParentID = ? ORDER BY Seq", [folder.ID]);
    expect(playlists.map((p) => [p.Name, p.Seq, p.Attribute])).toEqual([
      ["Friday", 1, 0],
      ["Empty", 2, 0]
    ]);
    expect(ids).toEqual({ s1: playlists[0].ID, s2: playlists[1].ID });
    expect(await readSyncFolder(db)).toEqual([
      { id: ids.s1, name: "Friday", trackIds: ["c", "a", "b"] },
      { id: ids.s2, name: "Empty", trackIds: [] }
    ]);
    const songs = await all<{ TrackNo: number }>(
      "SELECT TrackNo FROM djmdSongPlaylist WHERE PlaylistID = ? ORDER BY TrackNo",
      [ids.s1]
    );
    expect(songs.map((s) => s.TrackNo)).toEqual([1, 2, 3]);
    // every playlist gets its cloud filter row, as rekordbox adds one
    const filters = await all<{ PlaylistUUID: string }>(
      "SELECT PlaylistUUID FROM djmdCloudFilterPlaylist"
    );
    expect(filters.map((f) => f.PlaylistUUID).sort()).toEqual(playlists.map((p) => p.UUID).sort());

    // every written row took a fresh usn above the old counter, the counter ends on the last
    const usns = (
      await all<{ u: number }>(
        `SELECT rb_local_usn AS u FROM djmdPlaylist WHERE ID <> 'mine'
         UNION ALL SELECT rb_local_usn FROM djmdSongPlaylist WHERE PlaylistID <> 'mine'
         UNION ALL SELECT rb_local_usn FROM djmdCloudFilterPlaylist`
      )
    ).map((r) => r.u);
    expect(new Set(usns).size).toBe(usns.length);
    expect(Math.min(...usns)).toBe(1001);
    expect(await counter()).toBe(Math.max(...usns));
    expect(await userRows()).toEqual(before);
  });

  it("re-syncs by clearing and re-adding in the new order, without duplicates", async () => {
    const first = await sync([{ id: "s1", name: "Friday", trackIds: ["a", "b", "c"] }]);
    const second = await sync([{ id: "s1", name: "Friday", trackIds: ["c", "a"] }], first.ids);
    expect(second.ids.s1).toBe(first.ids.s1);
    expect((await readSyncFolder(db))[0].trackIds).toEqual(["c", "a"]);
  });

  it("writes nothing when rekordbox already matches", async () => {
    const first = await sync([{ id: "s1", name: "Friday", trackIds: ["a", "b"] }]);
    const count = await counter();
    const again = await sync([{ id: "s1", name: "Friday", trackIds: ["a", "b"] }], first.ids);
    expect(again.changed).toBe(false);
    expect(await counter()).toBe(count);
  });

  it("tells whether the folder already matches, without writing", async () => {
    const sets = [{ id: "s1", name: "Friday", trackIds: ["a", "gone", "b"] }];
    const { ids } = await sync(sets);
    const withIds = (xs: typeof sets) => xs.map((s) => ({ ...s, playlistId: ids[s.id] ?? null }));
    expect(await syncFolderMatches(db, withIds(sets), [])).toBe(true);
    expect(await syncFolderMatches(db, withIds([{ ...sets[0], trackIds: ["b", "a"] }]), [])).toBe(
      false
    );
    expect(await syncFolderMatches(db, withIds([{ ...sets[0], name: "Sat" }]), [])).toBe(false);
    expect(await syncFolderMatches(db, [], [ids.s1])).toBe(false);
  });

  it("renames, reorders and removes playlists to match the sets", async () => {
    const first = await sync([
      { id: "s1", name: "Friday", trackIds: ["a"] },
      { id: "s2", name: "Saturday", trackIds: ["b"] }
    ]);
    await sync([{ id: "s2", name: "Saturday late", trackIds: ["b"] }], first.ids, [first.ids.s1]);
    expect(await readSyncFolder(db)).toEqual([
      { id: first.ids.s2, name: "Saturday late", trackIds: ["b"] }
    ]);
    // the deleted set's tracks went with its playlist
    expect(
      await all("SELECT 1 FROM djmdSongPlaylist WHERE PlaylistID = ?", [first.ids.s1])
    ).toEqual([]);
  });

  it("keeps a playlist the DJ moved into the folder, after the sets", async () => {
    const first = await sync([{ id: "s1", name: "Friday", trackIds: ["a"] }]);
    await new Promise<void>((res, rej) =>
      db.run(
        "UPDATE djmdPlaylist SET ParentID = (SELECT ID FROM djmdPlaylist WHERE Name = ?) WHERE ID = 'mine'",
        [SYNC_FOLDER],
        (e) => (e ? rej(e) : res())
      )
    );
    const sets = [
      { id: "s1", name: "Friday", trackIds: ["a"] },
      { id: "s2", name: "Saturday", trackIds: ["b"] }
    ];
    const { ids } = await sync(sets, first.ids);
    const folder = await readSyncFolder(db);
    expect(folder.map((p) => p.name)).toEqual(["Friday", "Saturday", "Warmup"]);
    expect(folder[2]).toEqual({ id: "mine", name: "Warmup", trackIds: ["a"] });
    const synced = sets.map((s) => ({ ...s, playlistId: ids[s.id] }));
    expect(await syncFolderMatches(db, synced, [])).toBe(true);
    expect((await sync(sets, ids)).changed).toBe(false);
  });

  it("puts the DJ's subfolder and smart playlist after the sets too, each at its own place", async () => {
    const first = await sync([{ id: "s1", name: "Friday", trackIds: ["a"] }]);
    await all(
      `INSERT INTO djmdPlaylist (ID, Seq, Name, Attribute, ParentID, UUID, created_at, updated_at)
       SELECT v.column1, v.column2, v.column1, v.column3, f.ID, v.column1, 'x', 'x'
         FROM (VALUES ('sub', 2, 1), ('smart', 3, 4)) v, djmdPlaylist f WHERE f.Name = ?`,
      [SYNC_FOLDER]
    );
    const sets = [
      { id: "s1", name: "Friday", trackIds: ["a"] },
      { id: "s2", name: "Saturday", trackIds: ["b"] }
    ];
    const { ids } = await sync(sets, first.ids);
    expect(
      await all(
        `SELECT Name, Seq, Attribute FROM djmdPlaylist
          WHERE ParentID = (SELECT ID FROM djmdPlaylist WHERE Name = ?) ORDER BY Seq`,
        [SYNC_FOLDER]
      )
    ).toEqual([
      { Name: "Friday", Seq: 1, Attribute: 0 },
      { Name: "Saturday", Seq: 2, Attribute: 0 },
      { Name: "sub", Seq: 3, Attribute: 1 },
      { Name: "smart", Seq: 4, Attribute: 4 }
    ]);
    // neither is a set
    expect((await readSyncFolder(db)).map((p) => p.name)).toEqual(["Friday", "Saturday"]);
    expect((await sync(sets, ids)).changed).toBe(false);
  });

  it("overwrites hand edits made in rekordbox", async () => {
    const first = await sync([{ id: "s1", name: "Friday", trackIds: ["a", "b"] }]);
    await new Promise<void>((res, rej) =>
      db.run(
        "UPDATE djmdSongPlaylist SET ContentID = 'c' WHERE PlaylistID = ? AND TrackNo = 2",
        [first.ids.s1],
        (e) => (e ? rej(e) : res())
      )
    );
    expect(
      (await sync([{ id: "s1", name: "Friday", trackIds: ["a", "b"] }], first.ids)).changed
    ).toBe(true);
    expect((await readSyncFolder(db))[0].trackIds).toEqual(["a", "b"]);
  });

  it("recreates a playlist (or the folder) deleted in rekordbox", async () => {
    const first = await sync([{ id: "s1", name: "Friday", trackIds: ["a"] }]);
    await new Promise<void>((res) =>
      db.exec("DELETE FROM djmdPlaylist WHERE ID <> 'mine'", () => res())
    );
    const again = await sync([{ id: "s1", name: "Friday", trackIds: ["a"] }], first.ids);
    expect(again.ids.s1).not.toBe(first.ids.s1);
    expect(await readSyncFolder(db)).toEqual([
      { id: again.ids.s1, name: "Friday", trackIds: ["a"] }
    ]);
  });

  it("skips tracks no longer in the collection", async () => {
    const { skipped } = await sync([{ id: "s1", name: "Friday", trackIds: ["a", "gone", "nope"] }]);
    expect(skipped).toEqual(["gone", "nope"]);
    expect((await readSyncFolder(db))[0].trackIds).toEqual(["a"]);
  });

  it("writes nothing when none of the set tracks are in the collection (wrong master.db)", async () => {
    const { ids } = await sync([{ id: "s1", name: "Friday", trackIds: ["a", "b"] }]);
    const before = await counter();
    await expect(sync([{ id: "s1", name: "Friday", trackIds: ["x", "y"] }], ids)).rejects.toThrow(
      "None of the set tracks"
    );
    expect(await counter()).toBe(before);
    expect((await readSyncFolder(db))[0].trackIds).toEqual(["a", "b"]);
  });

  it("changes nothing when the write fails halfway", async () => {
    const before = await all("SELECT * FROM djmdPlaylist");
    await new Promise<void>((res) => db.exec("DROP TABLE djmdCloudFilterPlaylist", () => res()));
    await expect(sync([{ id: "s1", name: "Friday", trackIds: ["a"] }])).rejects.toThrow();
    expect(await all("SELECT * FROM djmdPlaylist")).toEqual(before);
    expect(await counter()).toBe(1000);
  });
});
