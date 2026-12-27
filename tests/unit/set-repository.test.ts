import {
  InMemorySetRepository,
  SetRepository,
  SqliteSetRepository
} from "@backend/nest/features/set-builder/set.repository";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, describe, expect, it, vi } from "vitest";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-sets-test-"));
afterAll(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // Windows keeps the still-open database files locked: the temp dir stays
  }
});

// better-sqlite3 is rebuilt for Electron's ABI: under plain Node it may not load,
// then the SQLite store is skipped (tryOpen returns null) and only the fallback runs.
let dbCount = 0;
const openSqlite = () => SqliteSetRepository.tryOpen(path.join(tmpDir, `sets-${dbCount++}.db`));
const sqliteAvailable = (() => {
  try {
    return openSqlite() !== null;
  } catch {
    return false;
  }
})();

/** The same behaviour from every store. */
function contract(name: string, make: () => SetRepository) {
  describe(name, () => {
    it("creates a set, empty, and lists it with its track count", () => {
      const repo = make();
      const set = repo.create("Friday");
      expect(set).toMatchObject({ name: "Friday", trackIds: [], target: [] });
      expect(repo.list()).toEqual([
        { id: set.id, name: "Friday", createdAt: set.createdAt, trackCount: 0 }
      ]);
    });

    it("keeps the tracks in play order, replacing them on every save", () => {
      const repo = make();
      const { id } = repo.create("Set");
      repo.saveTracks(id, ["3", "1", "2"]);
      expect(repo.get(id)?.trackIds).toEqual(["3", "1", "2"]);
      repo.saveTracks(id, ["1", "3"]);
      expect(repo.get(id)?.trackIds).toEqual(["1", "3"]);
      expect(repo.list()[0].trackCount).toBe(2);
    });

    it("remembers each set's rekordbox playlist, forgetting it with the set", () => {
      const repo = make();
      const a = repo.create("A");
      const b = repo.create("B");
      repo.savePlaylistIds({ [a.id]: "111", [b.id]: "222" });
      expect(repo.playlistIds()).toEqual({ [a.id]: "111", [b.id]: "222" });
      repo.delete(a.id);
      expect(repo.playlistIds()).toEqual({ [b.id]: "222" });
    });

    it("stores the target curve with its gaps", () => {
      const repo = make();
      const { id } = repo.create("Set");
      repo.saveTarget(id, [5, null, 7.5]);
      expect(repo.get(id)?.target).toEqual([5, null, 7.5]);
    });

    it("renames and deletes (tracks go with the set)", () => {
      const repo = make();
      const a = repo.create("A");
      const b = repo.create("B");
      repo.saveTracks(a.id, ["1"]);
      repo.rename(a.id, "Warmup set");
      expect(repo.get(a.id)?.name).toBe("Warmup set");
      repo.delete(a.id);
      expect(repo.get(a.id)).toBeNull();
      expect(repo.list().map((s) => s.id)).toEqual([b.id]);
    });

    it("duplicates a set with its tracks and target, leaving the original alone", () => {
      const repo = make();
      const src = repo.create("Friday");
      repo.saveTracks(src.id, ["3", "1"]);
      repo.saveTarget(src.id, [4, null]);
      const copy = repo.duplicate(src.id, "Friday (copy)")!;
      expect(copy.id).not.toBe(src.id);
      expect(copy).toMatchObject({
        name: "Friday (copy)",
        trackIds: ["3", "1"],
        target: [4, null]
      });
      repo.saveTracks(copy.id, ["9"]);
      expect(repo.get(src.id)?.trackIds).toEqual(["3", "1"]);
      expect(repo.list()).toHaveLength(2);
      expect(repo.duplicate("nope", "X")).toBeNull();
    });

    it("hands out copies, not its own state", () => {
      const repo = make();
      const { id } = repo.create("Set");
      repo.saveTracks(id, ["1"]);
      repo.get(id)!.trackIds.push("2");
      expect(repo.get(id)?.trackIds).toEqual(["1"]);
    });

    it("answers null for an unknown set", () => {
      expect(make().get("nope")).toBeNull();
    });

    it("remembers that the sets were imported, not that one was made", () => {
      const repo = make();
      repo.create("New");
      expect(repo.imported()).toBe(false);
      repo.markImported();
      expect(repo.imported()).toBe(true);
    });

    it("knows the rekordbox playlists of deleted sets, also of one deleted during a sync", () => {
      const repo = make();
      const [a, b, c] = ["A", "B", "C"].map((name) => repo.create(name).id);
      repo.savePlaylistIds({ [a]: "p1", [c]: "p3" });
      repo.delete(a);
      repo.delete(b); // its playlist is being written
      repo.savePlaylistIds({ [b]: "p2", [c]: "p3" });
      expect(repo.removedPlaylistIds().sort()).toEqual(["p1", "p2"]);
    });

    it("orders by a given creation time, newest first", () => {
      const repo = make();
      const t = Date.now();
      repo.create("Second", t - 1);
      repo.create("First", t);
      repo.create("Third", t - 2);
      expect(repo.list().map((s) => s.name)).toEqual(["First", "Second", "Third"]);
    });
  });
}

contract("InMemorySetRepository", () => new InMemorySetRepository());

describe.skipIf(!sqliteAvailable)("SqliteSetRepository", () => {
  contract("SQLite store", () => openSqlite()!);

  it("keeps the sets across a reopen of the file", () => {
    const file = path.join(tmpDir, "reopen.db");
    const first = SqliteSetRepository.tryOpen(file)!;
    const { id } = first.create("Saved");
    first.saveTracks(id, ["9", "8"]);
    first.saveTarget(id, [6]);
    const again = SqliteSetRepository.tryOpen(file)!;
    expect(again.get(id)).toMatchObject({ name: "Saved", trackIds: ["9", "8"], target: [6] });
    expect(again.imported()).toBe(false); // the import is still to come
    again.markImported();
    expect(SqliteSetRepository.tryOpen(file)!.imported()).toBe(true);
  });

  it("marks such a store also when its first start was cut off", () => {
    const file = path.join(tmpDir, "cut-off.db");
    SqliteSetRepository.tryOpen(file)!.create("Old");
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded like the store loads it
    const Database = require("better-sqlite3");
    new Database(file).exec("DROP TABLE meta");
    const cut = vi.spyOn(SqliteSetRepository.prototype, "markImported").mockImplementation(() => {
      throw new Error("the process is gone");
    });
    expect(() => SqliteSetRepository.tryOpen(file)).toThrow();
    cut.mockRestore();
    expect(SqliteSetRepository.tryOpen(file)!.imported()).toBe(true);
  });

  it("marks a store from before the marker that holds sets", () => {
    const file = path.join(tmpDir, "old.db");
    const old = SqliteSetRepository.tryOpen(file)!;
    old.create("Old");
    // as written before the marker existed
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded like the store loads it
    const Database = require("better-sqlite3");
    new Database(file).exec("DROP TABLE meta");
    expect(SqliteSetRepository.tryOpen(file)!.imported()).toBe(true);
  });
});
