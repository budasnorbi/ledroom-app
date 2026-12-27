import {
  applyRestore,
  backupsDir,
  createBackup,
  listBackups,
  lostData,
  requestRestore,
  SETS_DB,
  SHOWS_DB,
  startProblem,
  toKeep
} from "@backend/nest/features/backup/backup-files";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { SqliteTimelineRepository } from "@backend/nest/features/led/timeline.sqlite";
import { SqliteSetRepository } from "@backend/nest/features/set-builder/set.repository";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { longestBlock } from "../longest-block";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-backup-test-"));
let dir = "";
let n = 0;
beforeEach(() => {
  dir = path.join(root, String(n++));
  fs.mkdirSync(dir);
});
afterAll(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // Windows keeps the still-open database files locked: the temp dir stays
  }
});

const file = (name: string) => path.join(dir, name);
const read = (name: string) => fs.readFileSync(file(name), "utf8");
const names = () => listBackups(dir).map((b) => b.name);

/** A backup made of plain text files: putting one back does not look into them. */
function fakeBackup(name: string) {
  const folder = path.join(backupsDir(dir), name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, SHOWS_DB), "old shows");
  fs.writeFileSync(path.join(folder, SETS_DB), "old sets");
  fs.writeFileSync(path.join(folder, "info.json"), '{"songs":1,"sets":2}');
}
const NAME = "2026-12-20T10-00-00-000Z";

describe("lostData", () => {
  it("offers the newest backup that has what an empty or missing database held", () => {
    expect(lostData(dir)).toBeNull(); // a first start
    fakeBackup(NAME);
    fakeBackup("2026-12-21T10-00-00-000Z"); // made after the shows were lost
    const later = path.join(backupsDir(dir), "2026-12-21T10-00-00-000Z", "info.json");
    fs.writeFileSync(later, '{"songs":0,"sets":2}');
    fs.writeFileSync(file(SHOWS_DB), "shows");
    fs.writeFileSync(file(SETS_DB), "sets");
    expect(lostData(dir)).toBeNull();
    fs.writeFileSync(file(SHOWS_DB), ""); // a power cut
    expect(lostData(dir)).toMatchObject({ backup: { name: NAME }, shows: true, sets: false });
    requestRestore(dir, NAME, false, true);
    applyRestore(dir);
    expect([read(SHOWS_DB), read(SETS_DB)]).toEqual(["old shows", "sets"]);
    expect(lostData(dir)).toBeNull();
  });
});

describe("toKeep", () => {
  it("keeps the newest five and the last one of each of the last 14 days", () => {
    const at = (day: number, hour: number) => ({ at: new Date(2026, 0, day, hour).getTime() });
    const today = Array.from({ length: 8 }, (_, i) => at(30, 20 - i));
    const earlier = Array.from({ length: 20 }, (_, i) => [at(29 - i, 18), at(29 - i, 9)]).flat();
    const kept = toKeep([...today, ...earlier]);
    expect(kept.slice(0, 5)).toEqual(today.slice(0, 5));
    expect(kept.slice(5)).toEqual(Array.from({ length: 13 }, (_, i) => at(29 - i, 18)));
  });
});

describe("putting a backup back", () => {
  beforeEach(() => {
    fs.writeFileSync(file(SHOWS_DB), "new shows");
    fs.writeFileSync(file(`${SHOWS_DB}-wal`), "log of the new shows");
    fs.writeFileSync(file(SETS_DB), "new sets");
    fakeBackup(NAME);
  });

  it("does nothing when none was asked for", () => {
    applyRestore(dir);
    expect(read(SHOWS_DB)).toBe("new shows");
  });

  it("puts the shows back without their old log, leaves the sets, and does it once", () => {
    requestRestore(dir, NAME, false);
    applyRestore(dir);
    expect(read(SHOWS_DB)).toBe("old shows");
    expect(fs.existsSync(file(`${SHOWS_DB}-wal`))).toBe(false);
    expect(read(SETS_DB)).toBe("new sets");
    expect(read(path.join("backups", "replaced", SHOWS_DB))).toBe("new shows");
    fs.writeFileSync(file(SHOWS_DB), "newer shows");
    applyRestore(dir);
    expect(read(SHOWS_DB)).toBe("newer shows");
  });

  it("puts the sets back too when asked", () => {
    requestRestore(dir, NAME, true);
    applyRestore(dir);
    expect(read(SETS_DB)).toBe("old sets");
  });

  it("refuses a name that is no backup", () => {
    expect(() => requestRestore(dir, "../elsewhere", false)).toThrow("No such backup");
  });

  it("keeps what it replaced when it was cut off at any step", () => {
    const steps = ["renameSync", "rmSync"] as const;
    for (let done = 0; done < 14; done++) {
      dir = path.join(root, `cut-${done}`);
      fs.mkdirSync(dir);
      fs.writeFileSync(file(SHOWS_DB), "new shows");
      fs.writeFileSync(file(`${SHOWS_DB}-wal`), "log of the new shows");
      fs.writeFileSync(file(SETS_DB), "new sets");
      fakeBackup(NAME);
      requestRestore(dir, NAME, true);
      let n = 0;
      for (const step of steps) {
        const real = fs[step] as (...a: unknown[]) => void;
        // from here on nothing more reaches the disk: the process is gone
        vi.spyOn(fs, step).mockImplementation((...a: unknown[]) => void (n++ < done && real(...a)));
      }
      try {
        applyRestore(dir);
      } catch {
        // gone
      }
      vi.restoreAllMocks();
      applyRestore(dir); // the next start
      const at = `cut off after ${done}`;
      expect([at, read(SHOWS_DB), read(SETS_DB)]).toEqual([at, "old shows", "old sets"]);
      const kept = [SHOWS_DB, `${SHOWS_DB}-wal`, SETS_DB].map((f) =>
        read(path.join("backups", "replaced", f))
      );
      expect([at, ...kept]).toEqual([at, "new shows", "log of the new shows", "new sets"]);
      fs.writeFileSync(file(SHOWS_DB), "newer shows");
      applyRestore(dir);
      expect([at, read(SHOWS_DB)]).toEqual([at, "newer shows"]);
    }
  });

  it("never deletes what a cut-off restore replaced, also when it cannot be taken back", () => {
    requestRestore(dir, NAME, false);
    const replacing = path.join(backupsDir(dir), "replacing");
    fs.mkdirSync(replacing);
    fs.renameSync(file(SHOWS_DB), path.join(replacing, SHOWS_DB));
    const locked = vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw new Error("EBUSY");
    });
    expect(() => applyRestore(dir)).toThrow("EBUSY");
    locked.mockRestore();
    applyRestore(dir);
    expect(read(path.join("backups", "replaced", SHOWS_DB))).toBe("new shows");
  });

  it("offers a backup for a damaged database only, else says what to do", () => {
    const show = (reason: string) =>
      startProblem(`Cannot open the show database C:\\Users\\busy\\ledroom-timeline.db: ${reason}`);
    expect(show("file is not a database")).toEqual({ damaged: "shows", help: "" });
    expect(show("database disk image is malformed").damaged).toBe("shows");
    for (const [reason, help] of [
      ["database is locked", /Close it/],
      ["database or disk is full", /Free some space/],
      ["attempt to write a readonly database", /write-protected/],
      ["Cannot open database because the directory does not exist", /drive is connected/]
    ] as const)
      expect(show(reason)).toEqual({ damaged: null, help: expect.stringMatching(help) });
    const sets = "Cannot open the set database D:\\ledroom-sets.db: file is not a database";
    expect(startProblem(sets).damaged).toBe("sets");
    expect(startProblem("Nest can't resolve")).toEqual({ damaged: null, help: "" });
  });

  it("leaves everything as it was when a file cannot be replaced", () => {
    // a folder in the place of the copied file: the second database fails
    fs.mkdirSync(path.join(backupsDir(dir), NAME, "x"));
    fs.rmSync(path.join(backupsDir(dir), NAME, SETS_DB));
    fs.mkdirSync(path.join(backupsDir(dir), NAME, SETS_DB));
    requestRestore(dir, NAME, true);
    expect(() => applyRestore(dir)).toThrow();
    expect(read(SHOWS_DB)).toBe("new shows");
    expect(read(`${SHOWS_DB}-wal`)).toBe("log of the new shows");
    expect(read(SETS_DB)).toBe("new sets");
    applyRestore(dir); // not tried again
    expect(read(SHOWS_DB)).toBe("new shows");
  });
});

// better-sqlite3 is rebuilt for Electron's ABI: under plain Node it may not load.
const sqliteAvailable = (() => {
  try {
    return SqliteTimelineRepository.tryOpen(path.join(root, "probe.db")) !== null;
  } catch {
    return false;
  }
})();

describe.skipIf(!sqliteAvailable)("making a backup", () => {
  const region = (id: string) => ({
    id,
    songId: `song ${id}`,
    label: "Drop",
    startMs: 0,
    endMs: 1000,
    effect: { ...DEFAULT_WLED_EFFECT, fx: 1 }
  });

  it("copies open databases, once per change, and the copy opens with its shows", async () => {
    const shows = SqliteTimelineRepository.tryOpen(file(SHOWS_DB))!;
    SqliteSetRepository.tryOpen(file(SETS_DB))!.create("Friday");
    shows.upsertRegion(region("a"));
    await createBackup(dir);
    await createBackup(dir);
    expect(listBackups(dir)).toMatchObject([{ songs: 1, sets: 1 }]);
    shows.upsertRegion(region("b"));
    await createBackup(dir);
    expect(listBackups(dir).map((b) => b.songs)).toEqual([2, 1]);
    expect(fs.readdirSync(path.join(backupsDir(dir), names()[1])).sort()).toEqual(
      ["info.json", SETS_DB, SHOWS_DB].sort()
    );
    const copy = SqliteTimelineRepository.tryOpen(
      path.join(backupsDir(dir), names()[1], SHOWS_DB)
    )!;
    expect(copy.listRegions("song a")).toHaveLength(1);
    expect(copy.listRegions("song b")).toHaveLength(0);
  });

  it("drops old backups, but not the one about to be put back", async () => {
    SqliteTimelineRepository.tryOpen(file(SHOWS_DB));
    const hour = (h: number) => `2020-01-01T${h}-00-00-000Z`;
    for (let h = 10; h < 18; h++) fakeBackup(hour(h));
    await createBackup(dir, hour(11));
    expect(names().slice(1)).toEqual([hour(17), hour(16), hour(15), hour(14), hour(11)]);
  });

  it("makes no backup of a damaged database, the good ones stay", async () => {
    fakeBackup(NAME);
    fs.writeFileSync(file(SHOWS_DB), "x".repeat(8192));
    await expect(createBackup(dir)).rejects.toThrow();
    expect(names()).toEqual([NAME]);
    // its half-made copy goes: on a full disk no show could be saved beside it
    expect(fs.readdirSync(backupsDir(dir))).toEqual([NAME]);
  });

  it("keeps the backup just made when the clock was set back", async () => {
    SqliteTimelineRepository.tryOpen(file(SHOWS_DB));
    for (let day = 10; day < 28; day++) fakeBackup(`2099-01-${day}T10-00-00-000Z`);
    await createBackup(dir);
    expect(names().filter((n) => !n.startsWith("2099"))).toHaveLength(1);
  });

  it("does not hold up the app while it copies and checks a big database", async () => {
    const shows = SqliteTimelineRepository.tryOpen(file(SHOWS_DB))!;
    const db = shows["db"] as (typeof shows)["db"] & { close(): void };
    db.exec(`WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 90000)
      INSERT INTO regions (id, songId, startMs, endMs, effect)
      SELECT hex(randomblob(16)), i % 5000, i, i + 1, hex(randomblob(600)) FROM c`);
    const blocks: number[] = [];
    for (let i = 0; i < 3; i++) {
      db.exec(`UPDATE regions SET endMs = ${i} WHERE rowid = 1`);
      blocks.push(await longestBlock(() => createBackup(dir)));
    }
    db.close();
    expect(names()).toHaveLength(3);
    fs.rmSync(dir, { recursive: true }); // hundreds of MB
    expect(Math.min(...blocks)).toBeLessThan(100);
  }, 60_000);
});
