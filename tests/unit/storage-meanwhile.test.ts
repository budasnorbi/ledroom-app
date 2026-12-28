import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { SqliteTimelineRepository } from "@backend/nest/features/led/timeline.sqlite";
import fs from "fs";
import os from "os";
import path from "path";
import { RekordboxSyncService } from "@backend/nest/features/set-builder/rekordbox-sync.service";
import {
  InMemorySetRepository,
  SqliteSetRepository,
  type SetRepository
} from "@backend/nest/features/set-builder/set.repository";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("child_process", () => ({
  execFile: (cmd: string, _args: string[], cb: (e: unknown, out?: string) => void) =>
    cmd === "tasklist" ? cb(null, "") : cb({ code: 1 })
}));

const services: RekordboxSyncService[] = [];
afterEach(() => services.splice(0).forEach((s) => void s.onModuleDestroy()));

/** Start-up that finds "a" and "b" in the collection; `meanwhile` runs while master.db is read. */
async function startup(sets: SetRepository, meanwhile: () => void) {
  const rekordbox = {
    databasePath: "master.db",
    withOwnConnection: async () => {
      await Promise.resolve();
      meanwhile();
      return new Set(["a", "b"]);
    }
  } as never;
  const service = new RekordboxSyncService(rekordbox, sets);
  services.push(service);
  await (service as unknown as { startup(): Promise<void> }).startup();
  const { state, error } = service.getStatus();
  void service.onModuleDestroy();
  return { state, error };
}

const sqlite = (() => {
  try {
    return SqliteSetRepository.tryOpen(":memory:");
  } catch {
    return null;
  }
})();

describe("a set changed while the start-up looks for tracks gone from rekordbox", () => {
  it("keeps the DJ's new order", async () => {
    const sets = new InMemorySetRepository();
    sets.markImported();
    const { id } = sets.create("Friday");
    sets.saveTracks(id, ["a", "gone", "b"]);
    await startup(sets, () => sets.saveTracks(id, ["b", "gone", "a"]));
    expect(sets.get(id)?.trackIds).toEqual(["b", "a"]);
  });

  it.skipIf(!sqlite)("does not fail on a set deleted meanwhile", async () => {
    const sets = sqlite!;
    sets.markImported();
    const { id } = sets.create("Friday");
    sets.saveTracks(id, ["a", "gone", "b"]);
    const { error } = await startup(sets, () => sets.delete(id));
    expect(error).toBeNull();
  });
});

describe.skipIf(!sqlite)("tools/show-gen/db.ts on the real store", () => {
  it("a generated show whose curve was cut to a late start counts as not edited", async () => {
    const repo = SqliteTimelineRepository.tryOpen(":memory:")!;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-"));
    const db = async (v: number, ...args: string[]) => {
      const region = {
        id: "voice",
        songId: "s",
        label: "Vocal",
        startMs: 0,
        endMs: 8000,
        effect: { ...DEFAULT_WLED_EFFECT, fx: 1, fxName: "Fest Laser" },
        automation: { bri: [{ t: 0, v, bend: 0 }, { t: 8000, v: 200, bend: 0 }] } // prettier-ignore
      };
      const file = path.join(dir, "show.json");
      fs.writeFileSync(
        file,
        JSON.stringify({ songId: "s", palette: null, regions: [region], reasons: [], design: {} })
      );
      const out: string[] = [];
      const log = vi.spyOn(console, "log").mockImplementation((s) => void out.push(String(s)));
      vi.resetModules();
      const store = await import("@backend/nest/features/led/timeline.sqlite");
      vi.spyOn(store.SqliteTimelineRepository, "tryOpen").mockReturnValue(repo as never);
      const argv = process.argv;
      process.argv = ["node", "db.cjs", "test.db", ...args, ...(args[0] === "write" ? [file] : [])];
      await import("../../tools/show-gen/db");
      process.argv = argv;
      log.mockRestore();
      return out.join("\n");
    };
    await db(120, "write");
    expect(JSON.parse(await db(120, "untouched"))).toEqual(["s"]); // control: whole values
    // make_show.py cut(): the curve's value where the region now starts, to 3 decimals
    await db(120.417, "write");
    expect(JSON.parse(await db(120.417, "untouched"))).toEqual(["s"]);
    // remade without any edit: no correction of the DJ's to learn from
    await db(120.417, "write");
    expect(repo.getAppData("showCorrections")).toBeNull();
  });
});
