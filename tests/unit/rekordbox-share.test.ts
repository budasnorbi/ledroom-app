import sqlite3 from "@journeyapps/sqlcipher";
import fs from "fs";
import type { AddressInfo } from "net";
import os from "os";
import path from "path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ userData: "", rekordboxOpen: false }));
vi.mock("electron", () => ({
  app: { getPath: () => env.userData, commandLine: { hasSwitch: () => false } },
  safeStorage: { decryptStringAsync: async (b: Buffer) => ({ result: b.toString() }) }
}));
vi.mock("@backend/nest/features/set-builder/rekordbox-sync.service", async (actual) => ({
  ...(await actual<object>()),
  rekordboxRunning: async () => env.rekordboxOpen
}));

// a raw key, quoted for SQL: from a password SQLCipher takes long to make one, at every open
vi.mock("@backend/nest/features/rekordbox-db/rekordbox-db.repository", async (actual) => {
  const key = `x''${"ab".repeat(32)}''`;
  const { default: sqlcipher } = await import("@journeyapps/sqlcipher");
  return {
    ...(await actual<object>()),
    rekordboxDbKey: () => key,
    openMasterDb: (file: string) =>
      new Promise((res, rej) => {
        const db = new sqlcipher.Database(file, sqlcipher.OPEN_READWRITE, (e) => e && rej(e));
        db.exec(`PRAGMA cipher_compatibility = 4; PRAGMA key = '${key}'`, (e) =>
          e ? rej(e) : res(db)
        );
      })
  };
});

import { setSavedFolders } from "@backend/nest/features/app-config/folders";
import { HubClient } from "@backend/nest/features/nas-sync/hub-client";
import {
  folderMap,
  mapPath,
  mergeLibrary,
  mergeTracks
} from "@backend/nest/features/nas-sync/rekordbox-merge";
import {
  REKORDBOX_KEY,
  RekordboxShareService
} from "@backend/nest/features/nas-sync/rekordbox-share.service";
import { openMasterDb } from "@backend/nest/features/rekordbox-db/rekordbox-db.repository";
import { shareDir } from "@backend/nest/features/rekordbox-db/rekordbox-paths";
import { all, run } from "@backend/nest/features/set-builder/rekordbox-playlists";
// @ts-expect-error plain JavaScript: it runs on the NAS as it is
import { createHub, openHub } from "../../sync-hub/server.mjs";

// opening an encrypted database takes long on a busy computer
vi.setConfig({ testTimeout: 30_000 });
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-rb-")));
let n = 0;
const open: sqlite3.Database[] = [];
const closed = (db: sqlite3.Database) => new Promise<void>((res) => db.close(() => res()));
beforeEach(() => {
  env.rekordboxOpen = false;
});
afterEach(async () => {
  await Promise.all(open.splice(0).map(closed));
  setSavedFolders({});
});
afterAll(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // still locked on Windows
  }
});

const SYNC = `UUID TEXT, rb_data_status INTEGER DEFAULT 0, rb_local_data_status INTEGER DEFAULT 0, rb_local_deleted TINYINT DEFAULT 0, rb_local_synced TINYINT DEFAULT 0, usn BIGINT, rb_local_usn BIGINT, created_at DATETIME, updated_at DATETIME`;
const TABLES: Record<string, string> = {
  djmdContent: `FolderPath TEXT, FileNameL TEXT, FileSize INTEGER, Title TEXT, ArtistID TEXT, DJPlayCount INTEGER, TrackInfoUpdated TEXT, DeviceID TEXT, AnalysisDataPath TEXT, ImagePath TEXT, rb_file_id TEXT`,
  djmdPlaylist: `Seq INTEGER, Name TEXT, ImagePath TEXT, Attribute INTEGER, ParentID TEXT, SmartList TEXT`,
  djmdSongPlaylist: `PlaylistID TEXT, ContentID TEXT, TrackNo INTEGER`,
  djmdCloudFilterPlaylist: `PlaylistUUID TEXT, Seq INTEGER, ParentID TEXT`,
  djmdCue: `ContentID TEXT, InMsec INTEGER, Kind INTEGER`,
  contentCue: `ContentID TEXT, Cues TEXT`,
  contentFile: `ContentID TEXT, Path TEXT, Hash TEXT, rb_local_path TEXT`,
  contentActiveCensor: `ContentID TEXT`,
  djmdActiveCensor: `ContentID TEXT`,
  djmdMixerParam: `ContentID TEXT, GainHigh INTEGER`,
  djmdSongMyTag: `ContentID TEXT, MyTagID TEXT`,
  djmdSongHistory: `ContentID TEXT`,
  ...Object.fromEntries(
    ["Artist", "Album", "Genre", "Key", "Label", "Color", "MyTag"].map((t) => [
      `djmd${t}`,
      "Name TEXT"
    ])
  )
};

/** A computer's rekordbox folder, its music folder and LEDroom's data. */
async function library(device: string) {
  const dir = path.join(root, `${device}${n++}`);
  const music = path.join(dir, "music");
  const data = path.join(dir, "ledroom");
  const share = path.join(dir, "rekordbox", "share");
  for (const d of [music, data, share]) fs.mkdirSync(d, { recursive: true });
  const file = path.join(dir, "rekordbox", "master.db");
  await new Promise<void>((res) => new sqlite3.Database(file, () => res()).close());
  /** A connection of its own, as LEDroom opens them. */
  const own = async <T>(fn: (db: sqlite3.Database) => Promise<T>) => {
    const db = await openMasterDb(file);
    try {
      return await fn(db);
    } finally {
      await closed(db);
    }
  };
  // the tests' own work shares one: opening an encrypted database is slow
  const db = await openMasterDb(file);
  open.push(db);
  const use = <T>(fn: (db: sqlite3.Database) => Promise<T>) => fn(db);
  const sql = (q: string) =>
    use((db) => new Promise<void>((res, rej) => db.exec(q, (e) => (e ? rej(e) : res()))));
  await sql(
    Object.entries(TABLES)
      .map(([t, c]) => `CREATE TABLE ${t} (ID TEXT PRIMARY KEY, ${c}, ${SYNC});`)
      .join("") +
      `CREATE TABLE agentRegistry (registry_id TEXT PRIMARY KEY, int_1 BIGINT);
       CREATE TABLE djmdProperty (DBID TEXT PRIMARY KEY, DeviceID TEXT);
       INSERT INTO agentRegistry VALUES ('localUpdateCount', 1000);
       INSERT INTO djmdProperty VALUES ('db', '${device}');`
  );
  // rekordbox writes / on Windows too
  const at = (name: string) => path.join(music, name).replaceAll("\\", "/");
  return {
    ...{ dir, music, data, share, file, own, sql, at },
    rows: <T = Record<string, unknown>>(q: string) => use((db) => all<T>(db, q)),
    /** A song with a cue and a name, its file there unless `file` is false. */
    async song(id: string, name = `${id}.mp3`, hasFile = true) {
      if (hasFile) {
        fs.mkdirSync(path.dirname(at(name)), { recursive: true });
        fs.writeFileSync(at(name), id);
      }
      await use(async (db) => {
        await run(
          db,
          `INSERT INTO djmdContent (ID, FolderPath, FileNameL, Title, DeviceID, rb_file_id, AnalysisDataPath, DJPlayCount)
           VALUES (?, ?, ?, ?, ?, 'x', ?, 0)`,
          [id, at(name), path.basename(name), id, device, `/PIONEER/USBANLZ/${id}/ANLZ0000.DAT`]
        );
        await run(db, "INSERT INTO djmdCue (ID, ContentID, InMsec, Kind) VALUES (?, ?, 10, 1)", [
          `cue ${id}`,
          id
        ]);
      });
      const folder = path.join(share, "PIONEER/USBANLZ", id);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "ANLZ0000.DAT"), `grid of ${id}`);
    },
    async playlist(id: string, songs: string[], parent = "root", name = id, attribute = 0) {
      await sql(
        `DELETE FROM djmdSongPlaylist WHERE PlaylistID = '${id}';
         INSERT OR REPLACE INTO djmdPlaylist (ID, Seq, Name, Attribute, ParentID, UUID) VALUES ('${id}', 1, '${name}', ${attribute}, '${parent}', 'u ${id}');` +
          songs
            .map(
              (s, i) =>
                `INSERT INTO djmdSongPlaylist (ID, PlaylistID, ContentID, TrackNo) VALUES ('${device} ${id} ${s}', '${id}', '${s}', ${i + 1});`
            )
            .join("")
      );
    },
    tracks: async (id: string) =>
      (
        await use((db) =>
          all<{ ContentID: string }>(
            db,
            "SELECT ContentID FROM djmdSongPlaylist WHERE PlaylistID = ? ORDER BY TrackNo",
            [id]
          )
        )
      ).map((r) => r.ContentID)
  };
}
type Library = Awaited<ReturnType<typeof library>>;
const songs = async (lib: Library) =>
  (await lib.rows<{ ID: string }>("SELECT ID FROM djmdContent ORDER BY ID")).map((r) => r.ID);

/** What `lead` has now goes into `mac`, as after `base`. */
async function merge(lead: Library, mac: Library, base: string | null = null, rehearse = false) {
  const copy = path.join(root, `lead${n++}.db`);
  fs.copyFileSync(lead.file, copy);
  const result = await mac.own((db) => mergeLibrary(db, copy, base, { rehearse }));
  return { ...result, base: copy };
}

/** Two copies of one library with the songs a and b, in different folders. */
async function copies() {
  const [win, mac] = [await library("win"), await library("mac")];
  for (const lib of [win, mac]) {
    await lib.song("a", "House/a.mp3");
    await lib.song("b", "House/b.mp3");
    await lib.playlist("Warmup", ["a", "b"]);
  }
  return { win, mac };
}

describe("folderMap", () => {
  it("finds the leader's folders here from the songs both have", () => {
    const folders = folderMap([
      ["D:/Songs/songs/Dnb/x.mp3", "/Users/dj/Music/Songs/Dnb/x.mp3"],
      ["D:/Songs/songs/Peak/y.mp3", "/Users/dj/Music/Songs/Peak/y.mp3"],
      ["C:/Users/dj/z.wav", "C:/Users/dj/z.wav"]
    ]);
    expect(mapPath("D:/Songs/songs/New/n.mp3", folders)).toBe("/Users/dj/Music/Songs/New/n.mp3");
    expect(mapPath("D:/Songs/other/n.mp3", folders)).toBeNull();
    expect(mapPath("spotify:track:1", folders)).toBeNull();
  });

  it("does not take a song moved on one side for a folder with another name", () => {
    const same = (f: string): [string, string] => [`D:/Songs/${f}`, `/Music/${f}`];
    const moved: [string, string] = ["D:/Songs/Peak/m.mp3", "/Music/House/m.mp3"];
    const folders = folderMap([moved, same("Dnb/x.mp3"), same("Dnb/y.mp3")]);
    expect(mapPath("D:/Songs/Peak/m.mp3", folders)).toBe("/Music/Peak/m.mp3");
  });
});

describe("mergeLibrary", () => {
  it("brings new songs, cues and playlists, with paths of this computer, and keeps what is only here", async () => {
    const { win, mac } = await copies();
    await win.song("new", "Peak/new.mp3");
    fs.mkdirSync(path.dirname(mac.at("Peak/new.mp3")), { recursive: true });
    fs.writeFileSync(mac.at("Peak/new.mp3"), "new");
    await win.playlist("Warmup", ["new", "b", "a"]);
    await win.playlist("Peak", ["new"]);
    await win.sql(
      `UPDATE djmdCue SET InMsec = 99 WHERE ContentID = 'a';
       INSERT INTO djmdArtist (ID, Name) VALUES ('1', 'Artist'); UPDATE djmdContent SET ArtistID = '1', DJPlayCount = 2 WHERE ID = 'a';`
    );
    await mac.song("usb", "Usb/usb.mp3");
    await mac.playlist("Warmup", ["usb", "a", "b"]);
    await mac.playlist("Mine", ["usb", "a"]);
    await mac.sql(
      `INSERT INTO djmdSongHistory (ID, ContentID) VALUES ('h', 'a');
       INSERT INTO djmdCue (ID, ContentID, InMsec, Kind) VALUES ('mac cue', 'a', 5, 1);
       UPDATE djmdContent SET DJPlayCount = 7 WHERE ID = 'a';`
    );
    const before = fs.readFileSync(mac.file);
    const plan = await merge(win, mac, null, true);
    expect(plan).toMatchObject({ missing: 0 });
    expect(fs.readFileSync(mac.file).equals(before)).toBe(true); // only rehearsed

    expect((await merge(win, mac)).changed).toBe(plan.changed);
    expect(await songs(mac)).toEqual(["a", "b", "new", "usb"]);
    const [added] = await mac.rows("SELECT * FROM djmdContent WHERE ID = 'new'");
    expect(added).toMatchObject({
      FolderPath: mac.at("Peak/new.mp3"),
      rb_file_id: String(fs.statSync(mac.at("Peak/new.mp3")).ino),
      DeviceID: "mac"
    });
    expect(await mac.rows("SELECT * FROM djmdContent WHERE ID = 'a'")).toMatchObject([
      { FolderPath: mac.at("House/a.mp3"), ArtistID: "1", DJPlayCount: 7 }
    ]);
    expect(await mac.rows("SELECT ID, InMsec FROM djmdCue ORDER BY ID")).toEqual([
      { ID: "cue a", InMsec: 99 },
      { ID: "cue b", InMsec: 10 },
      { ID: "cue new", InMsec: 10 },
      { ID: "cue usb", InMsec: 10 }
    ]);
    expect(await mac.tracks("Warmup")).toEqual(["new", "b", "a", "usb"]);
    expect(await mac.tracks("Peak")).toEqual(["new"]);
    expect(await mac.tracks("Mine")).toEqual(["usb", "a"]);
    expect(await mac.rows("SELECT ID FROM djmdSongHistory")).toHaveLength(1);
    const [{ int_1: usn }] = await mac.rows<{ int_1: number }>("SELECT int_1 FROM agentRegistry");
    const [{ top }] = await mac.rows<{ top: number }>(
      "SELECT MAX(rb_local_usn) AS top FROM djmdSongPlaylist"
    );
    expect(usn).toBeGreaterThan(1000);
    expect(top).toBeLessThanOrEqual(usn);
    // the same again changes nothing
    expect((await merge(win, mac)).changed).toBe(0);
  });

  it("takes away what the leader deleted since the last time, nothing else", async () => {
    const { win, mac } = await copies();
    await win.song("c");
    await win.playlist("Old", ["a"], "root", "Old", 1);
    await mac.song("usb");
    const { base } = await merge(win, mac);
    await mac.playlist("Mine", ["b", "usb"], "Old");
    const numbers = "SELECT TrackNo FROM djmdSongPlaylist WHERE PlaylistID = 'Mine'";
    await win.sql(
      `DELETE FROM djmdContent WHERE ID = 'b'; DELETE FROM djmdCue WHERE ContentID = 'b';
       DELETE FROM djmdSongPlaylist WHERE ContentID = 'b'; DELETE FROM djmdPlaylist WHERE ID = 'Old';`
    );
    await merge(win, mac, base);
    expect(await songs(mac)).toEqual(["a", "c", "usb"]);
    expect(await mac.rows("SELECT ID FROM djmdCue WHERE ContentID = 'b'")).toEqual([]);
    expect(await mac.tracks("Mine")).toEqual(["usb"]);
    expect(await mac.rows(numbers)).toEqual([{ TrackNo: 1 }]);
    expect(await mac.rows("SELECT ID, ParentID FROM djmdPlaylist ORDER BY ID")).toEqual([
      { ID: "Mine", ParentID: "root" },
      { ID: "Warmup", ParentID: "root" }
    ]);
  });

  it("leaves the LedRoom Sets folder to each computer", async () => {
    const { win, mac } = await copies();
    for (const [lib, set] of [
      [win, "win set"],
      [mac, "mac set"]
    ] as const) {
      await lib.playlist("folder", [], "root", "LedRoom Sets", 1);
      await lib.playlist(set, ["a"], "folder");
    }
    const { base } = await merge(win, mac);
    await win.sql("DELETE FROM djmdPlaylist WHERE ID = 'win set'");
    await merge(win, mac, base);
    const ids = await mac.rows("SELECT ID FROM djmdPlaylist ORDER BY ID");
    expect(ids).toEqual([{ ID: "Warmup" }, { ID: "folder" }, { ID: "mac set" }]);
  });

  it("a song moved on the leader keeps playing here until its file has moved too", async () => {
    const { win, mac } = await copies();
    await win.sql(`UPDATE djmdContent SET FolderPath = '${win.at("Peak/b.mp3")}' WHERE ID = 'b'`);
    const place = async () =>
      (await mac.rows("SELECT FolderPath FROM djmdContent WHERE ID = 'b'"))[0].FolderPath;
    expect((await merge(win, mac)).missing).toBe(1);
    expect(await place()).toBe(mac.at("House/b.mp3"));
    fs.mkdirSync(mac.at("Peak"));
    fs.renameSync(mac.at("House/b.mp3"), mac.at("Peak/b.mp3"));
    expect((await merge(win, mac)).missing).toBe(0);
    expect(await place()).toBe(mac.at("Peak/b.mp3"));
  });

  it("a new song waits when the file in its place is another recording", async () => {
    const { win, mac } = await copies();
    await win.song("new", "Peak/track.mp3");
    await win.sql("UPDATE djmdContent SET FileSize = 3 WHERE ID = 'new'");
    fs.mkdirSync(mac.at("Peak"));
    fs.writeFileSync(mac.at("Peak/track.mp3"), "another recording");
    expect((await merge(win, mac)).missing).toBe(1);
    fs.writeFileSync(mac.at("Peak/track.mp3"), "new");
    expect((await merge(win, mac)).missing).toBe(0);
  });

  it("finds a file whose accents are written the other way", async () => {
    const { win, mac } = await copies();
    await win.song("new", "Bj\u00f6rk/\u00f6.mp3".normalize("NFD"));
    const here = mac.at("Bj\u00f6rk/\u00f6.mp3".normalize("NFC"));
    fs.mkdirSync(path.dirname(here));
    fs.writeFileSync(here, "new");
    expect((await merge(win, mac)).missing).toBe(0);
    if (process.platform !== "darwin")
      expect(await mac.rows("SELECT FolderPath FROM djmdContent WHERE ID = 'new'")).toEqual([
        { FolderPath: here }
      ]);
    expect(await merge(win, mac)).toMatchObject({ changed: 0, missing: 0 });
  });

  it("a rehearsal of a big change leaves the database's files alone", async () => {
    const { win, mac } = await copies();
    await win.sql(
      `WITH n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
       INSERT INTO djmdArtist (ID, Name) SELECT i, hex(zeroblob(200)) FROM n`
    );
    await mac.sql("PRAGMA journal_mode = WAL; UPDATE djmdContent SET DJPlayCount = 1");
    const copy = path.join(root, `lead${n++}.db`);
    fs.copyFileSync(win.file, copy);
    const files = () => [mac.file, `${mac.file}-wal`].map((f) => fs.readFileSync(f));
    const before = files();
    const { changed } = await mac.own(async (db) => {
      await run(db, "PRAGMA cache_size = 10"); // more than fits in memory, as with a real library
      return mergeLibrary(db, copy, null, { rehearse: true });
    });
    expect(changed).toBeGreaterThanOrEqual(300);
    expect(files().every((f, i) => f.equals(before[i]))).toBe(true);
  });

  it("the paths of analysis files are this computer's", async () => {
    const { win, mac } = await copies();
    await win.sql(
      `INSERT INTO contentFile (ID, ContentID, Path, rb_local_path)
       VALUES ('f', 'a', '/PIONEER/a.DAT', '/Users/dj/share/PIONEER/a.DAT')`
    );
    await merge(win, mac);
    expect(await mac.rows("SELECT rb_local_path FROM contentFile")).toEqual([
      { rb_local_path: path.join(shareDir(), "PIONEER", "a.DAT") }
    ]);
  });

  it("refuses a library that is no copy of this one, of another version, empty or mostly gone", async () => {
    const { win, mac } = await copies();
    const { base } = await merge(win, mac);
    const before = await songs(mac);
    const many = path.join(root, `many${n++}.db`);
    fs.copyFileSync(base, many);
    const db = await openMasterDb(many);
    for (let i = 0; i < 12; i++)
      await run(db, "INSERT INTO djmdContent (ID, FolderPath) VALUES (?, ?)", [`m${i}`, `/m${i}`]);
    await closed(db);
    await expect(merge(win, mac, many)).rejects.toThrow("12 of 14 songs were deleted");
    await win.sql("DELETE FROM djmdContent; ");
    await expect(merge(win, mac, base)).rejects.toThrow("empty");
    await win.song("z");
    await win.sql("ALTER TABLE djmdCue ADD COLUMN Later TEXT");
    await expect(merge(win, mac)).rejects.toThrow("different rekordbox versions");
    await win.sql("UPDATE djmdProperty SET DBID = 'other'");
    await expect(merge(win, mac)).rejects.toThrow("not a copy");
    expect(await songs(mac)).toEqual(before);
  });
});

describe("RekordboxShareService", () => {
  /** LEDroom on the computer of a library. */
  function app(
    lib: Library,
    client: HubClient,
    role: "lead" | "follow" | "both",
    id: string = role
  ) {
    const told: string[] = [];
    const service = new RekordboxShareService(
      { databasePath: lib.file, withOwnConnection: lib.own } as never,
      { changedOutside: () => told.push("sets") } as never,
      { refresh: async () => told.push("library") } as never,
      { takeOutsideSetup: () => told.push("window") } as never
    );
    const here = async () => {
      env.userData = lib.data;
      setSavedFolders({ rekordboxDir: path.dirname(lib.file) });
      Object.defineProperty(process, "platform", { value: id === "win" ? "win32" : "darwin" });
      const { docs } = await client.list();
      return docs[REKORDBOX_KEY] ?? 0;
    };
    return {
      told,
      service,
      async sync(go = () => true) {
        await service.sync(client, { role, id }, await here(), go);
        return service.status();
      }
    };
  }
  async function setup() {
    const { win, mac } = await copies();
    const files = path.join(root, `files${n++}`);
    const server = createHub(openHub(path.join(root, `hub${n++}.db`)), "a long password", files);
    await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
    closers.push(() => (server.closeAllConnections(), server.close()));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const password = Buffer.from("a long password").toString("base64");
    const client = new HubClient({ url, password });
    return { win, mac, files, client, lead: app(win, client, "lead"), follow: app(mac, client, "follow") }; // prettier-ignore
  }
  const { platform } = process;
  afterEach(() => Object.defineProperty(process, "platform", { value: platform }));
  const closers: (() => void)[] = [];
  afterEach(() => closers.splice(0).forEach((close) => close()));
  const grid = (lib: Library, id: string) =>
    path.join(lib.share, "PIONEER/USBANLZ", id, "ANLZ0000.DAT");

  it("sends the library and its analysis, and puts them in place with a backup", async () => {
    const { win, mac, files, lead, follow } = await setup();
    await win.song("new");
    fs.writeFileSync(grid(win, "a"), "corrected grid");
    expect(await lead.sync()).toMatchObject({ error: null, waiting: false });
    const sent = fs.readdirSync(files).length;
    await lead.sync();
    expect(fs.readdirSync(files)).toHaveLength(sent); // nothing changed, nothing sent
    expect(await follow.sync()).toMatchObject({ error: null, missing: 1, source: os.hostname() });
    expect(await songs(mac)).toEqual(["a", "b", "new"]);
    expect(fs.readFileSync(grid(mac, "a"), "utf8")).toBe("corrected grid");
    expect(fs.readFileSync(grid(mac, "new"), "utf8")).toBe("grid of new");
    expect(follow.told).toEqual(["library", "sets", "window"]);
    const [backup] = fs.readdirSync(path.join(mac.data, "rekordbox-backups"));
    const kept = path.join(mac.data, "rekordbox-backups", backup);
    expect(fs.existsSync(path.join(kept, "master.db"))).toBe(true);
    expect(fs.readFileSync(path.join(kept, "PIONEER/USBANLZ/a/ANLZ0000.DAT"), "utf8")).toBe(
      "grid of a"
    );
    // deleted on the leader later: the library taken before is the measure
    await win.sql("DELETE FROM djmdContent WHERE ID = 'new'");
    await lead.sync();
    await follow.sync();
    expect(await songs(mac)).toEqual(["a", "b"]);
  });

  it("waits for rekordbox to close on both sides, and stops when the music starts", async () => {
    const { win, mac, lead, follow } = await setup();
    await win.song("new");
    env.rekordboxOpen = true;
    expect(await lead.sync()).toMatchObject({ waiting: true, behind: false, at: null });
    env.rekordboxOpen = false;
    await lead.sync();
    env.rekordboxOpen = true;
    expect(await follow.sync()).toMatchObject({ waiting: true, behind: true, at: null });
    env.rekordboxOpen = false;
    await follow.sync(() => false);
    expect(await songs(mac)).toEqual(["a", "b"]);
    expect(await follow.sync()).toMatchObject({ waiting: false, behind: false, error: null });
    expect(await songs(mac)).toEqual(["a", "b", "new"]);
  });

  it("a send that was not finished takes no files from the version the others still get", async () => {
    const { mac, win, files, client, lead, follow } = await setup();
    await win.song("new");
    await lead.sync();
    const unused = path.join(files, "0".repeat(64));
    fs.writeFileSync(unused, "of an older version");
    const daysAgo = Date.now() / 1000 - 3 * 86_400;
    for (const name of fs.readdirSync(files)) fs.utimesSync(path.join(files, name), daysAgo, daysAgo); // prettier-ignore
    await client.missingFiles(["1".repeat(64)]); // the next version's; then the music starts
    expect(fs.existsSync(unused)).toBe(false);
    expect(await follow.sync()).toMatchObject({ error: null });
    expect(await songs(mac)).toEqual(["a", "b", "new"]);
  });

  it("a file the hub said it has is still there when another computer sends meanwhile", async () => {
    const { files, client } = await setup();
    const old = "2".repeat(64);
    fs.writeFileSync(path.join(files, old), "of an older version");
    const daysAgo = Date.now() / 1000 - 3 * 86_400;
    fs.utimesSync(path.join(files, old), daysAgo, daysAgo);
    expect(await client.missingFiles([old])).toEqual([]);
    await client.missingFiles(["1".repeat(64)]);
    expect(fs.existsSync(path.join(files, old))).toBe(true);
  });

  it("another role picked during a sync: the old one leaves no state, the new one waits for it", async () => {
    const { client, lead } = await setup();
    const steps: string[] = [];
    const put = client.put.bind(client);
    let second: Promise<unknown> | undefined;
    vi.spyOn(client, "put").mockImplementation(async (...args) => {
      const rev = await put(...args);
      if (second) return rev;
      lead.service.reset();
      second = lead.sync().then(() => steps.push("second"));
      await new Promise((r) => setTimeout(r, 300));
      steps.push("first");
      return rev;
    });
    const list = vi.spyOn(client, "missingFiles");
    await lead.sync(() => !second);
    expect(list).toHaveBeenCalledTimes(1);
    expect(lead.service.status().at).toBeNull();
    await second;
    expect(steps).toEqual(["first", "second"]);
    expect(lead.service.status()).toMatchObject({ error: null, at: expect.any(Number) });
  });

  it("a second computer that leads takes over: the first one stops and says so", async () => {
    const { win, mac, client, lead } = await setup();
    await lead.sync();
    const second = app(mac, client, "lead", "second");
    expect(await second.sync()).toMatchObject({ error: null });
    await win.song("late");
    expect((await lead.sync()).error).toContain("only one computer can lead");
  });

  it("writes nowhere but in rekordbox's share folder", async () => {
    const { mac, client, follow, lead } = await setup();
    await lead.sync();
    const { doc, rev } = await client.get(REKORDBOX_KEY);
    const { files, ...rest } = doc as { files: Record<string, string> };
    const [hash] = Object.values(files);
    for (const bad of ["/PIONEER/USBANLZ/../../../evil", "/evil", "/PIONEER/USBANLZ/a\\..\\evil"]) {
      const { rev: now } = await client.get(REKORDBOX_KEY);
      await client.put(REKORDBOX_KEY, now, { ...rest, files: { [bad]: hash } });
      expect((await follow.sync()).error, bad).not.toBeNull();
    }
    expect(rev).toBeGreaterThan(0);
    expect(fs.readdirSync(mac.dir).sort()).toEqual(["ledroom", "music", "rekordbox"]);
  });

  describe("both ways", () => {
    /** Two computers in step, each with a song of its own that both have by now. */
    async function pair() {
      const { win, mac, client } = await setup();
      const apps = { win: app(win, client, "both", "win"), mac: app(mac, client, "both", "mac") };
      const both = { win, mac, client, apps };
      for (const lib of [win, mac]) for (const f of ["c.mp3", "usb.mp3"]) fs.writeFileSync(lib.at(f), f); // prettier-ignore
      await win.song("c");
      await mac.song("usb");
      await win.sql("UPDATE djmdCue SET InMsec = 1 WHERE ContentID = 'a'");
      await mac.sql("UPDATE djmdCue SET InMsec = 2 WHERE ContentID = 'a'");
      await mac.playlist("Mine", ["usb", "a"]);
      await settle(both);
      return both;
    }
    type Pair = Pick<Awaited<ReturnType<typeof setup>>, "win" | "mac" | "client"> & {
      apps: Record<"win" | "mac", ReturnType<typeof app>>;
    };
    /** Syncs until nobody has anything to send, which must not take long. */
    async function settle({ apps, client }: Pair, order: ("win" | "mac")[] = ["win", "mac"]) {
      let last = -1;
      for (let i = 0; i < 4; i++) {
        for (const name of order) expect((await apps[name].sync()).error).toBeNull();
        const rev = (await client.list()).docs[REKORDBOX_KEY];
        if (rev === last) return;
        last = rev;
      }
      throw new Error("the computers send back and forth");
    }
    const cue = async (lib: Library, id: string) =>
      (await lib.rows<{ InMsec: number }>(`SELECT InMsec FROM djmdCue WHERE ContentID = '${id}'`)).map((r) => r.InMsec); // prettier-ignore

    it("a song kept in another folder on each computer is not sent back and forth", async () => {
      const { win, mac, client } = await setup();
      const apps = { win: app(win, client, "both", "win"), mac: app(mac, client, "both", "mac") };
      const both = { win, mac, client, apps };
      const move = async (lib: Library, id: string, from: string, to: string) => {
        fs.mkdirSync(path.dirname(lib.at(to)), { recursive: true });
        fs.renameSync(lib.at(from), lib.at(to));
        await lib.sql(`UPDATE djmdContent SET FolderPath = '${lib.at(to)}' WHERE ID = '${id}'`);
      };
      const place = async (lib: Library, id: string) =>
        (await lib.rows(`SELECT FolderPath FROM djmdContent WHERE ID = '${id}'`))[0].FolderPath;
      // stays in place: tells which folder is which
      await win.song("c", "House/c.mp3");
      fs.writeFileSync(mac.at("House/c.mp3"), "c");
      await move(win, "a", "House/a.mp3", "Exports/a.flac");
      await settle(both);
      expect(await place(win, "a")).toBe(win.at("Exports/a.flac"));
      expect(await place(mac, "a")).toBe(mac.at("House/a.mp3"));

      // one moved on purpose still goes over
      await move(win, "b", "House/b.mp3", "Peak/b.mp3");
      fs.mkdirSync(mac.at("Peak"), { recursive: true });
      fs.renameSync(mac.at("House/b.mp3"), mac.at("Peak/b.mp3"));
      await settle(both);
      expect(await place(mac, "b")).toBe(mac.at("Peak/b.mp3"));
      expect(await place(mac, "a")).toBe(mac.at("House/a.mp3"));
    });

    it("a song converted on one computer: each says of its own file what it is", async () => {
      const both = await pair();
      const { win, mac } = both;
      fs.writeFileSync(win.at("House/a.flac"), "flac");
      await win.sql(
        `UPDATE djmdContent SET FolderPath = '${win.at("House/a.flac")}', FileNameL = 'a.flac', FileSize = 4 WHERE ID = 'a'`
      );
      const files = async () =>
        Promise.all(
          [win, mac].map(async (lib) => {
            const [row] = await lib.rows<{ FolderPath: string; FileNameL: string }>(
              "SELECT FolderPath, FileNameL FROM djmdContent WHERE ID = 'a'"
            );
            return [path.basename(row.FolderPath), row.FileNameL];
          })
        );
      const apart = [
        ["a.flac", "a.flac"],
        ["a.mp3", "a.mp3"]
      ];
      await settle(both);
      expect(await files()).toEqual(apart);
      // edits still go both ways, and the older file does not come back
      await mac.sql("UPDATE djmdCue SET InMsec = 33 WHERE ContentID = 'a'");
      await settle(both, ["mac", "win"]);
      expect(await cue(win, "a")).toEqual([33]);
      await win.sql("UPDATE djmdCue SET InMsec = 44 WHERE ContentID = 'a'");
      await settle(both);
      expect(await cue(mac, "a")).toEqual([44]);
      expect(await files()).toEqual(apart);
      // the old file goes: the new one takes its place, with an edit made here meanwhile
      fs.writeFileSync(mac.at("House/a.flac"), "flac");
      fs.rmSync(mac.at("House/a.mp3"));
      await mac.sql("UPDATE djmdCue SET InMsec = 55 WHERE ContentID = 'a'");
      await win.sql("UPDATE djmdContent SET Title = 'b2' WHERE ID = 'b'");
      await settle(both);
      expect(await files()).toEqual([apart[0], apart[0]]);
      expect(await cue(win, "a")).toEqual([55]);
    });

    it("the first time everything comes together, and Windows counts where they differ", async () => {
      const { win, mac } = await pair();
      for (const lib of [win, mac]) {
        expect(await songs(lib)).toEqual(["a", "b", "c", "usb"]);
        expect(await cue(lib, "a")).toEqual([1]);
        expect(await lib.tracks("Mine")).toEqual(["usb", "a"]);
      }
      const [{ FolderPath }] = await win.rows(
        "SELECT FolderPath FROM djmdContent WHERE ID = 'usb'"
      );
      expect(FolderPath).toBe(win.at("usb.mp3"));
    });

    it("edits, deletes and playlists go both ways", async () => {
      const both = await pair();
      const { win, mac } = both;
      await mac.sql(
        `UPDATE djmdCue SET InMsec = 22 WHERE ContentID = 'b';
         DELETE FROM djmdContent WHERE ID = 'c'; DELETE FROM djmdCue WHERE ContentID = 'c';
         DELETE FROM djmdPlaylist WHERE ID = 'Mine'; DELETE FROM djmdSongPlaylist WHERE PlaylistID = 'Mine';`
      );
      await mac.playlist("Warmup", ["a", "b", "usb"]);
      fs.writeFileSync(grid(mac, "b"), "grid from the mac");
      await win.sql("UPDATE djmdCue SET InMsec = 11 WHERE ContentID = 'a'");
      await win.playlist("Warmup", ["b", "a"], "root", "Opening");
      await settle(both, ["mac", "win"]);
      for (const lib of [win, mac]) {
        expect(await songs(lib)).toEqual(["a", "b", "usb"]);
        expect([await cue(lib, "a"), await cue(lib, "b")]).toEqual([[11], [22]]);
        expect(fs.readFileSync(grid(lib, "b"), "utf8")).toBe("grid from the mac");
        expect(await lib.tracks("Warmup")).toEqual(["b", "a", "usb"]);
        expect(await lib.rows("SELECT Name FROM djmdPlaylist")).toEqual([{ Name: "Opening" }]);
      }
    });

    it.each([["win", "mac"] as const, ["mac", "win"] as const])(
      "a song both changed is Windows', with its grid, whoever is first (%s)",
      async (...order) => {
        const both = await pair();
        for (const [lib, ms] of [
          [both.win, 11],
          [both.mac, 22]
        ] as const) {
          await lib.sql(`UPDATE djmdCue SET InMsec = ${ms} WHERE ContentID = 'a'`);
          fs.writeFileSync(grid(lib, "a"), `grid ${ms}`);
        }
        await settle(both, [...order]);
        for (const lib of [both.win, both.mac]) {
          expect(await cue(lib, "a")).toEqual([11]);
          expect(fs.readFileSync(grid(lib, "a"), "utf8")).toBe("grid 11");
        }
      }
    );

    it("an edit counts over a delete, on either side", async () => {
      const both = await pair();
      const { win, mac } = both;
      const drop = (id: string) => `DELETE FROM djmdContent WHERE ID = '${id}'; DELETE FROM djmdCue WHERE ContentID = '${id}'`; // prettier-ignore
      // on b only the grid
      fs.writeFileSync(grid(win, "b"), "corrected");
      await win.sql(`${drop("c")}; UPDATE djmdCue SET InMsec = 5 WHERE ContentID = 'usb'`);
      await mac.sql(
        `${drop("usb")}; ${drop("b")}; UPDATE djmdCue SET InMsec = 6 WHERE ContentID = 'c'`
      );
      await settle(both);
      for (const lib of [win, mac]) {
        expect(await songs(lib)).toEqual(["a", "b", "c", "usb"]);
        expect([await cue(lib, "usb"), await cue(lib, "c")]).toEqual([[5], [6]]);
      }
    });

    it("a grid corrected in rekordbox while the other's version arrives is kept", async () => {
      const both = await pair();
      const { win, mac, client, apps } = both;
      fs.writeFileSync(grid(mac, "a"), "grid from the mac");
      await mac.sql("UPDATE djmdCue SET InMsec = 22 WHERE ContentID = 'a'");
      await apps.mac.sync();
      const getFile = client.getFile.bind(client);
      const spy = vi.spyOn(client, "getFile").mockImplementation(async (hash) => {
        const data = await getFile(hash);
        if (Buffer.from(data).toString() === "grid from the mac") {
          spy.mockRestore();
          fs.writeFileSync(grid(win, "a"), "corrected here");
          await win.sql("UPDATE djmdCue SET InMsec = 12 WHERE ContentID = 'a'");
        }
        return data;
      });
      await settle(both);
      for (const lib of [win, mac]) {
        expect(fs.readFileSync(grid(lib, "a"), "utf8")).toBe("corrected here");
        expect(await cue(lib, "a")).toEqual([12]);
      }
    });

    it("a song waits for its file, and is not deleted where it came from meanwhile", async () => {
      const both = await pair();
      const { win, mac, client, apps } = both;
      await mac.song("m");
      await mac.playlist("Warmup", ["a", "m", "b"]);
      await settle(both, ["mac", "win"]);
      expect(await songs(win)).toEqual(["a", "b", "c", "usb"]);
      expect(await win.tracks("Warmup")).toEqual(["a", "b"]);
      expect(await apps.win.sync()).toMatchObject({ missing: 1, error: null });
      await win.sql("UPDATE djmdCue SET InMsec = 77 WHERE ContentID = 'b'");
      await settle(both);
      expect(await songs(mac)).toContain("m");
      expect(await mac.tracks("Warmup")).toEqual(["a", "m", "b"]);
      expect(await cue(mac, "b")).toEqual([77]);
      fs.writeFileSync(win.at("m.mp3"), "m");
      // LEDroom looks again after a while, and when it starts
      await settle({ ...both, apps: { ...apps, win: app(win, client, "both", "win") } });
      expect(await songs(win)).toContain("m");
      expect(await win.tracks("Warmup")).toEqual(["a", "m", "b"]);
      expect(fs.readFileSync(grid(win, "m"), "utf8")).toBe("grid of m");
    });

    it("the same file imported on both stays one entry on each", async () => {
      const both = await pair();
      await both.win.song("w1", "new.mp3");
      await both.mac.song("m1", "new.mp3");
      await settle(both);
      expect(await songs(both.win)).toEqual(["a", "b", "c", "usb", "w1"]);
      expect(await songs(both.mac)).toEqual(["a", "b", "c", "m1", "usb"]);
      expect(await both.apps.mac.sync()).toMatchObject({ doubles: 1, missing: 0 });
    });

    it("an older library put back from a backup deletes nothing on the other", async () => {
      const both = await pair();
      const { win, mac } = both;
      const old = await win.rows<{ int_1: number }>("SELECT int_1 FROM agentRegistry");
      fs.writeFileSync(mac.at("late.mp3"), "late");
      await win.song("late");
      await win.sql("UPDATE agentRegistry SET int_1 = int_1 + 5");
      await settle(both);
      await win.sql(
        `DELETE FROM djmdContent WHERE ID = 'late'; DELETE FROM djmdCue WHERE ContentID = 'late';
         UPDATE agentRegistry SET int_1 = ${old[0].int_1}`
      );
      await settle(both);
      for (const lib of [win, mac]) expect(await songs(lib)).toContain("late");
    });

    it("party requests stay on the computer that got them, until moved to another folder", async () => {
      const both = await pair();
      const { win, mac, client } = both;
      const sent = async () => (await client.list()).docs[REKORDBOX_KEY];
      const before = await sent();
      await mac.song("wish", "PartyRequests/wish.mp3");
      await win.song("asked", "PartyRequests/asked.mp3");
      await mac.playlist("P", ["wish", "a"], "root", "Party Requests");
      await mac.sql(
        "INSERT INTO djmdSongPlaylist (ID, PlaylistID, ContentID, TrackNo) VALUES ('w', 'Mine', 'wish', 3)"
      );
      await settle(both);
      expect(await sent()).toBe(before);

      // other changes go on, and take nothing of them away
      await win.sql("UPDATE djmdCue SET InMsec = 77 WHERE ContentID = 'b'");
      await settle(both);
      await mac.sql("UPDATE djmdCue SET InMsec = 88 WHERE ContentID = 'c'");
      await settle(both);
      expect([await cue(mac, "b"), await cue(win, "c")]).toEqual([[77], [88]]);
      expect(await songs(win)).toEqual(["a", "asked", "b", "c", "usb"]);
      expect(await songs(mac)).toEqual(["a", "b", "c", "usb", "wish"]);
      expect(await win.rows("SELECT ID FROM djmdPlaylist WHERE ID = 'P'")).toEqual([]);
      expect(await mac.tracks("P")).toEqual(["wish", "a"]);
      expect(await mac.tracks("Mine")).toEqual(["usb", "a", "wish"]);
      expect(await win.tracks("Mine")).toEqual(["usb", "a"]);
      expect(fs.existsSync(path.join(win.share, "PIONEER/USBANLZ/wish"))).toBe(false);
      expect(both.apps.win.service.status().missing).toBe(0);

      // kept for good
      for (const lib of [win, mac]) fs.writeFileSync(lib.at("House/wish.mp3"), "wish");
      await mac.sql(
        `UPDATE djmdContent SET FolderPath = '${mac.at("House/wish.mp3")}' WHERE ID = 'wish'`
      );
      await settle(both);
      expect(await songs(win)).toContain("wish");
    });

    it("party requests both had before are not deleted on either", async () => {
      const both = await pair();
      const { win, mac } = both;
      // synced as other songs, then the folder got its name: what an older LEDroom left behind
      for (const lib of [win, mac]) {
        await lib.song("old", "Requests/old.mp3");
        await lib.playlist("P", ["old"], "root", "Party Requests");
      }
      await settle(both);
      fs.mkdirSync(path.dirname(mac.at("PartyRequests/old.mp3")), { recursive: true });
      fs.writeFileSync(mac.at("PartyRequests/old.mp3"), "old");
      await mac.sql(
        `UPDATE djmdContent SET FolderPath = '${mac.at("PartyRequests/old.mp3")}' WHERE ID = 'old'`
      );
      await win.sql(
        "DELETE FROM djmdContent WHERE ID = 'old'; DELETE FROM djmdSongPlaylist WHERE ContentID = 'old'; UPDATE djmdCue SET InMsec = 5 WHERE ContentID = 'b'"
      );
      await settle(both);
      expect(await cue(mac, "b")).toEqual([5]);
      expect(await songs(mac)).toContain("old");
      expect(await mac.tracks("P")).toEqual(["old"]);
    });

    it("a library that lost many songs is neither sent nor taken", async () => {
      const both = await pair();
      const { win, mac, apps } = both;
      for (let i = 0; i < 12; i++) {
        fs.writeFileSync(mac.at(`m${i}.mp3`), "m");
        await win.song(`m${i}`);
      }
      await settle(both);
      await mac.sql("DELETE FROM djmdContent WHERE ID LIKE 'm%'");
      expect((await apps.mac.sync()).error).toContain("12 of 16 songs were deleted");
      expect((await apps.win.sync()).error).toBeNull();
      expect(await songs(win)).toHaveLength(16);
    });
  });
});

describe("mergeTracks", () => {
  const merged = (base: string, mine: string, theirs: string, wins: boolean) => {
    const list = (s: string) => [...s].map((ContentID) => ({ ContentID }));
    const result = mergeTracks(list(base), list(mine), list(theirs), wins);
    return result.map((t) => t.ContentID).join("");
  };
  it("keeps what either added, drops what either removed, in the winner's order", () => {
    expect(merged("abc", "abc", "cab", true)).toBe("cab");
    expect(merged("abc", "bca", "abc", false)).toBe("bca");
    expect(merged("abc", "cbax", "aby", true)).toBe("baxy");
    expect(merged("abc", "cbax", "aby", false)).toBe("abyx");
  });
});
