import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import { TransportService } from "@backend/nest/features/led/transport.service";
import { SqliteTimelineRepository } from "@backend/nest/features/led/timeline.sqlite";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-timeline-test-"));
afterAll(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // Windows keeps the still-open database files locked: the temp dir stays
  }
});

// better-sqlite3 is rebuilt for Electron's ABI: under plain Node it may not load.
const sqliteAvailable = (() => {
  try {
    return SqliteTimelineRepository.tryOpen(path.join(tmpDir, "probe.db")) !== null;
  } catch {
    return false;
  }
})();

describe.skipIf(!sqliteAvailable)("SqliteTimelineRepository", () => {
  it("keeps the saved shows of a version 2 database (raising the reset version would drop them)", () => {
    const file = path.join(tmpDir, "shows.db");
    const first = SqliteTimelineRepository.tryOpen(file)!;
    first.upsertRegion({
      id: "r1",
      songId: "song",
      label: "Drop",
      startMs: 0,
      endMs: 1000,
      effect: { ...DEFAULT_WLED_EFFECT, fx: 1 }
    });
    // as every database in use today is stamped
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded like the store loads it
    const Database = require("better-sqlite3");
    new Database(file).pragma("user_version = 2");
    expect(
      SqliteTimelineRepository.tryOpen(file)!
        .listRegions("song")
        .map((r) => r.id)
    ).toEqual(["r1"]);
  });

  it("finishes adding the stage columns when that was cut off after the first", () => {
    const file = path.join(tmpDir, "stage-columns.db");
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded like the store loads it
    const Database = require("better-sqlite3");
    new Database(file).exec(
      "CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, latencyMs INTEGER NOT NULL, idle TEXT NOT NULL, x REAL)"
    );
    SqliteTimelineRepository.tryOpen(file);
    const columns = new Database(file).pragma("table_info(devices)") as { name: string }[];
    expect(columns.map((c) => c.name)).toEqual(expect.arrayContaining(["x", "y", "rotation"]));
  });

  describe("song data an earlier version kept under one key", () => {
    const example = (songId: string, title = songId) => ({ songId, title, regions: [] });
    const mark = (at: string) => ({ at, ms: 1, regions: [] });
    /** The keys as an earlier version reads and writes them. */
    const earlier = (repo: SqliteTimelineRepository, marks = [mark("1")]) => {
      repo.saveAppData("showExamples", [example("9"), example("2")]);
      repo.saveAppData("offMarks", { "9": marks });
      repo.saveAppData("generatedShows", { "9": { at: "1", regions: [] } });
    };
    const examples = (repo: SqliteTimelineRepository) =>
      repo.listSongData("showExamples").map(([id, e]) => `${id} ${(e as { title: string }).title}`);
    /** A database from before the split. */
    const oldFile = (name: string) => {
      const file = path.join(tmpDir, name);
      const repo = SqliteTimelineRepository.tryOpen(file)!;
      earlier(repo);
      repo["db"].exec("DELETE FROM app_settings WHERE key LIKE '%Split'");
      return file;
    };

    it("gets an entry per song, in the same order, the old value set aside", () => {
      const repo = SqliteTimelineRepository.tryOpen(oldFile("split.db"))!;
      expect(examples(repo)).toEqual(["9 9", "2 2"]);
      expect(repo.getSongData("offMarks", "9")).toEqual([mark("1")]);
      expect(repo.getSongData("generatedShows", "9")).toEqual({ at: "1", regions: [] });
      expect(repo.getAppData("showExamples")).toBeNull();
      expect(repo.getAppData("showExamplesBeforeSplit")).toEqual([example("9"), example("2")]);
      repo.saveSongData("showExamples", "9", example("9", "again"));
      expect(examples(repo)).toEqual(["2 2", "9 again"]); // the one saved last at the end
      repo.saveSongData("showExamples", "2", null);
      expect(examples(repo)).toEqual(["9 again"]);
    });

    it("stays whole when the split stops halfway, and is split at the next start", () => {
      const file = oldFile("halfway.db");
      const db = SqliteTimelineRepository.tryOpen(path.join(tmpDir, "other.db"))!["db"];
      db.exec(`ATTACH '${file.replaceAll("'", "''")}' AS old`);
      db.exec(`CREATE TRIGGER old.full BEFORE INSERT ON app_settings
        WHEN NEW.key = 'showExamples:2' BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const stopped = SqliteTimelineRepository.tryOpen(file)!;
      expect(examples(stopped)).toEqual([]);
      expect(stopped.getAppData("showExamples")).toHaveLength(2);
      stopped.saveSongData("showExamples", "9", example("9", "newer"));
      db.exec("DROP TRIGGER old.full; DETACH old");
      expect(examples(SqliteTimelineRepository.tryOpen(file)!).sort()).toEqual(["2 2", "9 newer"]);
    });

    it("an earlier version opened since leaves the entries, and what it saved comes in", () => {
      const file = path.join(tmpDir, "downgrade.db");
      const repo = SqliteTimelineRepository.tryOpen(file)!;
      repo.saveSongData("showExamples", "1", example("1"));
      repo.saveSongData("showExamples", "2", example("2", "before"));
      repo.saveSongData("offMarks", "9", [mark("0")]);
      earlier(repo);
      const back = SqliteTimelineRepository.tryOpen(file)!;
      expect(examples(back)).toEqual(["1 1", "9 9", "2 2"]);
      expect(back.getSongData("offMarks", "9")).toEqual([mark("0"), mark("1")]);
    });

    it("split by LEDroom and the generator at once, no mark is doubled, nothing dropped comes back", () => {
      const store = SqliteTimelineRepository.prototype;
      const { inTransaction } = store;
      /** Opened while another program is just ahead with the split of show log (0) or marks (1). */
      const openBehind = (name: string, at: number) => {
        const file = oldFile(name);
        const spy = vi.spyOn(store, "inTransaction");
        if (at) spy.mockImplementationOnce(inTransaction);
        spy.mockImplementationOnce(function (this: SqliteTimelineRepository, fn) {
          SqliteTimelineRepository.tryOpen(file)!.saveSongData("showExamples", "2", null);
          return inTransaction.call(this, fn) as never;
        });
        const repo = SqliteTimelineRepository.tryOpen(file)!;
        spy.mockRestore();
        return repo;
      };
      expect(examples(openBehind("log.db", 0))).toEqual(["9 9"]);
      expect(openBehind("marks.db", 1).getSongData("offMarks", "9")).toEqual([mark("1")]);
    });

    it("one that cannot be read does not keep the shows from opening", () => {
      const file = oldFile("damaged.db");
      const repo = SqliteTimelineRepository.tryOpen(file)!;
      repo["db"].prepare("INSERT INTO app_settings VALUES ('offMarks', '{cut')").run();
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      expect(examples(SqliteTimelineRepository.tryOpen(file)!)).toHaveLength(2);
    });

    it("saving one song reads and writes no other song's", () => {
      const repo = SqliteTimelineRepository.tryOpen(path.join(tmpDir, "one-song.db"))!;
      const led = Object.create(LedService.prototype) as LedService;
      Object.assign(led, { timeline: repo, songId: null, regions: [] });
      const other = "INSERT INTO app_settings VALUES (?, '{cut')"; // reading it would throw
      for (const name of ["showExamples", "offMarks", "generatedShows"])
        repo["db"].prepare(other).run(`${name}:other`);
      led.saveShowExample({ songId: "s", title: "S", regions: [{}] } as never);
      led.addOffMark("s", 5);
      led.addOffMark("s", 6);
      expect(repo.getSongData("showExamples", "s")).toMatchObject({ title: "S" });
      expect(led.getOffMarks("s").map((m) => m.ms)).toEqual([5, 6]);
      led.clearOffMarks("s");
      expect(led.getOffMarks("s")).toEqual([]);
      led.saveShowExample({ songId: "s", title: "S", regions: [] });
      expect(repo.getSongData("showExamples", "s")).toBeNull();
    });
  });

  it("keeps a region's group, a linked copy's too", () => {
    const repo = SqliteTimelineRepository.tryOpen(path.join(tmpDir, "groups.db"))!;
    const placement = { songId: "song", groupId: "g1" };
    repo.upsertRegion({
      ...placement,
      id: "a",
      label: "A",
      startMs: 0,
      endMs: 1000,
      effect: DEFAULT_WLED_EFFECT
    });
    repo.upsertRegion({ ...placement, id: "b", startMs: 1000, endMs: 2000, parentId: "a" });
    expect(repo.listRegions("song").map((r) => [r.id, r.groupId])).toEqual([
      ["a", "g1"],
      ["b", "g1"]
    ]);
  });

  it("keeps a hidden region hidden (eye off), a linked copy's too, and shows it again", () => {
    const repo = SqliteTimelineRepository.tryOpen(path.join(tmpDir, "hidden.db"))!;
    const placement = { songId: "song" };
    const a = {
      ...placement,
      id: "a",
      label: "A",
      startMs: 0,
      endMs: 1000,
      effect: DEFAULT_WLED_EFFECT
    };
    repo.upsertRegion({ ...a, hidden: true });
    repo.upsertRegion({
      ...placement,
      id: "b",
      startMs: 1000,
      endMs: 2000,
      parentId: "a",
      hidden: true
    });
    expect(repo.listRegions("song").map((r) => [r.id, r.hidden])).toEqual([
      ["a", true],
      ["b", true]
    ]);
    repo.upsertRegion(a);
    expect(repo.getRegion("a")?.hidden).toBeUndefined();
  });

  it("takes strips and segments off the regions of an older database, keeping a copy of it", () => {
    const file = path.join(tmpDir, "targets.db");
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded like the store loads it
    const Database = require("better-sqlite3");
    const old = new Database(file);
    old.exec(`
      CREATE TABLE regions (
        id TEXT PRIMARY KEY, songId TEXT NOT NULL, startMs REAL NOT NULL, endMs REAL NOT NULL,
        deviceId TEXT NOT NULL, segId INTEGER NOT NULL, effect TEXT NOT NULL,
        automation TEXT, label TEXT NOT NULL DEFAULT 'Region',
        allStrips INTEGER NOT NULL DEFAULT 0, allSegments INTEGER NOT NULL DEFAULT 0,
        layer INTEGER NOT NULL DEFAULT 0, parentId TEXT, groupId TEXT,
        hidden INTEGER NOT NULL DEFAULT 0
      );
      PRAGMA user_version = 3;
    `);
    const add = old.prepare(
      "INSERT INTO regions (id, songId, startMs, endMs, deviceId, segId, effect, label, allStrips, parentId) VALUES (?, 'song', ?, ?, 'strip', 1, ?, ?, 1, ?)"
    );
    add.run("a", 0, 1000, JSON.stringify(DEFAULT_WLED_EFFECT), "Drop", null);
    add.run("b", 1000, 2000, "null", "", "a");
    old.close();

    // a copy cut off by a crash on an earlier start isn't taken for a good one
    fs.writeFileSync(`${file}.before-scene.tmp`, "cut off");
    const repo = SqliteTimelineRepository.tryOpen(file)!;
    expect(fs.existsSync(`${file}.before-scene.tmp`)).toBe(false);
    expect(repo.listRegions("song")).toMatchObject([
      { id: "a", label: "Drop", effect: DEFAULT_WLED_EFFECT },
      { id: "b", parentId: "a" }
    ]);
    // saving works on the new layout, a region's spread too
    repo.upsertRegion({ ...repo.getRegion("a")!, spread: "flow" } as never);
    expect(repo.getRegion("a")).toMatchObject({ spread: "flow" });
    // a linked copy keeps a strip group of its own
    repo.upsertRegion({ ...repo.getRegion("b")!, stripGroup: "left" });
    expect(repo.getRegion("b")).toMatchObject({ parentId: "a", stripGroup: "left" });
    // the copy still names the strips
    const copy = new Database(`${file}.before-scene`, { readonly: true });
    expect(copy.prepare("SELECT deviceId, segId FROM regions WHERE id = 'a'").get()).toEqual({
      deviceId: "strip",
      segId: 1
    });
    copy.close();
    // opened again: nothing left to move
    expect(SqliteTimelineRepository.tryOpen(file)!.listRegions("song")).toHaveLength(2);
  });
});

describe.skipIf(!sqliteAvailable)(
  "a show written by another process while its song is open",
  () => {
    let n = 0;
    let led: LedService;
    afterEach(() => led.stop());

    const region = (id: string, startMs: number, fx: number) => ({
      ...{ id, songId: "s", label: id, startMs, endMs: startMs + 1000 },
      effect: { ...DEFAULT_WLED_EFFECT, fx }
    });
    const copy = { ...{ id: "copy", songId: "s", startMs: 5000, endMs: 6000 }, parentId: "old1" };
    const oldShow = [region("old1", 0, 1), region("old2", 2000, 1), copy];
    const newShow = [region("new1", 0, 2), region("new2", 1500, 2)];
    const strip = { name: "strip", host: "h", mac: null, latencyMs: 0, idle: "off" as const };

    /** LEDroom with song "s" open, and the same file opened by a second connection. */
    function open() {
      const file = path.join(tmpDir, `outside${n++}.db`);
      const repo = SqliteTimelineRepository.tryOpen(file)!;
      const applySegment = vi.fn();
      let onCatalog: (host: string, catalog: object) => void = () => undefined;
      const answers: Record<string, unknown> = {
        onCatalogChanged: (cb: typeof onCatalog) => (onCatalog = cb),
        ...{ applySegment, canStream: () => false, savedLedCount: () => null },
        ...{ takesWindows: () => false, ownSegmentIds: () => [0] }
      };
      const wled = new Proxy(answers, {
        get: (t, k: string) => t[k] ?? (() => undefined)
      }) as never;
      led = new LedService(
        new TransportService(),
        repo,
        wled,
        { onFound: () => undefined } as never,
        new LayerSegments(wled)
      );
      led.upsertDevice({ ...strip, x: null, y: null, rotation: 0 });
      repo.replaceRegions("s", oldShow);
      led.loadSong("s", { bpm: 120, startOffsetMs: 0, beats: [], encoderDelayMs: 0 } as never);
      const told: (string | null)[] = [];
      led.onOutsideWrite((id) => told.push(id));
      const ids = () => repo.listRegions("s").map((r) => r.id);
      const shownFx = () => applySegment.mock.calls.at(-1)?.[2].fx;
      const catalog = () => onCatalog("h", { effects: ["Solid", "Blink", "Wipe"] });
      const other = SqliteTimelineRepository.tryOpen(file)!;
      return { file, repo, other, told, ids, shownFx, catalog };
    }

    it("db.ts write: an edit made before LEDroom saw it is refused, the new show stays whole", async () => {
      const { file, repo, told, ids, shownFx } = open();
      led.play(500);
      expect(shownFx()).toBe(1);
      const show = path.join(tmpDir, "show.json");
      const more = { palette: [[255, 0, 0], [0, 0, 255]], reasons: [], design: {} }; // prettier-ignore
      fs.writeFileSync(show, JSON.stringify({ songId: "s", regions: newShow, ...more }));
      const argv = process.argv;
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      process.argv = ["node", "db.cjs", file, "write", show];
      await import("../../tools/show-gen/db");
      process.argv = argv;
      log.mockRestore();

      expect(() => led.saveRegions([region("old1", 300, 1)])).toThrow("replaced");
      expect(ids()).toEqual(["new1", "new2"]);
      expect(told).toEqual(["s"]);
      led.takeOutsideShow(); // the generator's exit, and the next look
      expect(told).toEqual(["s"]);
      led.sync(600);
      led.play(600);
      expect(shownFx()).toBe(2);
      expect(repo.getSongSettings("s")?.palette).toEqual(more.palette);
    });

    it("an edit still on its way when LEDroom saw it is refused too, also from the song before", () => {
      const { other, told, ids } = open();
      other.replaceRegions("s", newShow);
      led.takeOutsideShow();
      expect(told).toEqual(["s"]);
      const late = [
        () => led.upsertRegion(region("old2", 2100, 1)),
        () => led.saveRegions([copy]),
        // a new linked copy of an old region
        () => led.saveRegions([{ ...copy, id: "copy2" }]),
        // the split of an old region: neither half is saved
        () => led.saveRegions([region("half", 500, 1), region("old1", 0, 1)])
      ];
      for (const save of late) expect(save).toThrow("replaced");
      led.saveRegions([], ["old1"]); // nothing to delete any more
      led.loadSong("empty", { bpm: 120, startOffsetMs: 0, beats: [], encoderDelayMs: 0 } as never);
      for (const save of late) expect(save).toThrow("replaced");
      expect(ids()).toEqual(["new1", "new2"]);
      expect(led.upsertRegion(region("new1", 100, 2)).startMs).toBe(100); // the new show is edited as ever
    });

    it("is told whatever reads the show first: the next song, a delete, the strip's effect list", async () => {
      for (const first of ["song", "delete", "catalog"]) {
        const { other, told, ids, catalog } = open();
        other.replaceRegions("s", newShow);
        if (first === "song")
          led.loadSong("t", { bpm: 120, startOffsetMs: 0, beats: [], encoderDelayMs: 0 } as never);
        else if (first === "delete") led.saveRegions([], ["old1"]);
        else catalog();
        await vi.waitFor(() => expect(told, first).toEqual(["s"]));
        expect(() => led.upsertRegion(region("old2", 2100, 1)), first).toThrow("replaced");
        expect(ids(), first).toEqual(["new1", "new2"]);
      }
    });

    it("undo and redo swap the whole show, the edits undone after it are saved again", () => {
      const { other, ids } = open();
      other.replaceRegions("s", newShow);
      led.takeOutsideShow();
      const newIds = ["new1", "new2"];
      led.saveRegions(oldShow, newIds);
      expect(ids()).toEqual(["old1", "old2", "copy"]);
      led.saveRegions([region("old2", 2500, 1)]); // one more step back
      led.saveRegions(newShow, ["old1", "old2", "copy"]);
      expect(ids()).toEqual(newIds);
    });

    it("a whole show put in place of the one just replaced does not mix with the new one", () => {
      const { other, ids } = open();
      other.replaceRegions("s", newShow);
      led.takeOutsideShow();
      // a show from a file, sent before the editor heard of the new one
      const save = () => led.saveRegions([region("file1", 0, 1)], ["old1", "old2", "copy"]);
      expect(save).toThrow("replaced");
      expect(ids()).toEqual(["new1", "new2"]);
    });

    it("an edit of the new show is saved, also when the editor read that show before LEDroom looked", () => {
      const { other, repo, ids } = open();
      other.replaceRegions("s", newShow);
      led.saveRegions([region("new1", 100, 2)]);
      expect(ids()).toEqual(["new1", "new2"]);
      expect(repo.getRegion("new1")?.startMs).toBe(100);
    });

    it("the NAS sync's edit of the open show, with the same region ids, is told and played", () => {
      const { other, told, ids, shownFx } = open();
      led.play(500);
      other.replaceRegions("s", [region("old1", 0, 2), region("old2", 2000, 1), copy]);
      led.takeOutsideShow("s");
      other.upsertRegion({ ...region("x", 0, 1), songId: "t" });
      led.takeOutsideShow("t");
      expect(told).toEqual(["s", null]);
      led.sync(600);
      led.play(600);
      expect(shownFx()).toBe(2);
      led.saveRegions([region("old2", 2500, 1)]);
      expect(ids()).toEqual(["old1", "old2", "copy"]);
    });

    it("the NAS sync's strips and stages are taken over, and the window is told", () => {
      const { other } = open();
      const told = vi.fn();
      led.onDevicesChanged(told);
      const [strip] = led.listDevices();
      other.upsertDevice({ ...strip, name: "renamed" });
      led.takeOutsideSetup();
      expect(led.listDevices().map((d) => d.name)).toEqual(["renamed"]);
      expect(told).toHaveBeenCalledOnce();
    });

    it("a show cleared outside: playback goes dark on it, undo brings it back", () => {
      const { other, told, ids } = open();
      other.clearSong("s");
      led.takeOutsideShow();
      expect(told).toEqual(["s"]);
      expect(led.listRegions("s")).toEqual([]);
      led.saveRegions(oldShow);
      expect(ids()).toEqual(["old1", "old2", "copy"]);
    });

    it("another song's show or other data leaves the open show and its edits alone", () => {
      const { other, told, ids } = open();
      other.upsertRegion({ ...region("x", 0, 1), songId: "t" });
      led.upsertRegion(region("old1", 300, 1));
      expect(told).toEqual([null]);
      other.saveAppData("generatedShows", {});
      led.takeOutsideShow();
      led.takeOutsideShow();
      expect(told).toEqual([null, null]);
      led.saveRegions([], ["old2"]); // LEDroom's own writes are no news
      led.takeOutsideShow();
      expect(told).toEqual([null, null]);
      expect(ids()).toEqual(["old1", "copy"]);
    });
  }
);
