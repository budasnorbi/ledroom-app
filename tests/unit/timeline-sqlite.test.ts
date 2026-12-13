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
});
