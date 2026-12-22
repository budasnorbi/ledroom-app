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
      deviceId: "strip",
      segId: 0,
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
    const placement = { songId: "song", deviceId: "strip", segId: 0, groupId: "g1" };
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
    const placement = { songId: "song", deviceId: "strip", segId: 0 };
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

  it("moves version 2 regions to all segments, except ones that would clash", () => {
    const file = path.join(tmpDir, "segments.db");
    const repo = SqliteTimelineRepository.tryOpen(file)!;
    const region = (id: string, segId: number, startMs: number, endMs: number) => ({
      id,
      songId: "song",
      label: id,
      startMs,
      endMs,
      deviceId: "strip",
      segId,
      effect: DEFAULT_WLED_EFFECT
    });
    repo.upsertRegion(region("alone", 0, 0, 1000));
    repo.upsertRegion(region("left", 0, 2000, 3000));
    repo.upsertRegion(region("right", 1, 2500, 3500));
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded like the store loads it
    const Database = require("better-sqlite3");
    new Database(file).pragma("user_version = 2");
    const all = Object.fromEntries(
      SqliteTimelineRepository.tryOpen(file)!
        .listRegions("song")
        .map((r) => [r.id, !!r.allSegments])
    );
    expect(all).toEqual({ alone: true, left: false, right: false });
  });
});
