import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { SqliteTimelineRepository } from "@backend/nest/features/led/timeline.sqlite";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, describe, expect, it } from "vitest";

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
