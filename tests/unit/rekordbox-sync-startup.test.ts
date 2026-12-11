import { RekordboxSyncService } from "@backend/nest/features/set-builder/rekordbox-sync.service";
import {
  readSyncFolder,
  type FolderPlaylist
} from "@backend/nest/features/set-builder/rekordbox-playlists";
import { InMemorySetRepository } from "@backend/nest/features/set-builder/set.repository";
import { afterEach, describe, expect, it } from "vitest";

const services: RekordboxSyncService[] = [];
afterEach(() => services.splice(0).forEach((s) => s.onModuleDestroy()));

/** The service's start-up against a rekordbox folder and collection, no real database. */
async function startup(sets: InMemorySetRepository, folder: FolderPlaylist[], library: string[]) {
  // the folder read, else the collection check
  const rekordbox = {
    withOwnConnection: async (fn: unknown) => (fn === readSyncFolder ? folder : new Set(library))
  } as never;
  const service = new RekordboxSyncService(rekordbox, sets);
  services.push(service);
  await (service as unknown as { startup(): Promise<void> }).startup();
  service.onModuleDestroy(); // no sync: only the start-up is under test
  return service;
}

const folder: FolderPlaylist[] = [
  { id: "p1", name: "Friday", trackIds: ["a", "b"] },
  { id: "p2", name: "Saturday", trackIds: ["c"] },
  { id: "p3", name: "Sunday", trackIds: [] }
];

describe("RekordboxSyncService start-up", () => {
  it("rebuilds fresh app data from the rekordbox folder, in its order", async () => {
    const sets = new InMemorySetRepository();
    const service = await startup(sets, folder, ["a", "b", "c"]);
    const list = sets.list();
    expect(list.map((s) => s.name)).toEqual(["Friday", "Saturday", "Sunday"]);
    expect(sets.get(list[0].id)?.trackIds).toEqual(["a", "b"]);
    expect(sets.playlistIds()).toEqual({
      [list[0].id]: "p1",
      [list[1].id]: "p2",
      [list[2].id]: "p3"
    });
    expect(service.getStatus().setsVersion).toBe(1);
  });

  it("does not bring back sets the user deleted", async () => {
    const sets = new InMemorySetRepository();
    sets.delete(sets.create("Deleted before the sync ran").id);
    await startup(sets, folder, ["a", "b", "c"]);
    expect(sets.list()).toEqual([]);
  });

  it("drops set tracks gone from the collection", async () => {
    const sets = new InMemorySetRepository();
    const { id } = sets.create("Set");
    sets.saveTracks(id, ["a", "gone", "b"]);
    await startup(sets, [], ["a", "b"]);
    expect(sets.get(id)?.trackIds).toEqual(["a", "b"]);
  });

  it("keeps the set tracks when none of them are in the collection (wrong master.db)", async () => {
    const sets = new InMemorySetRepository();
    const { id } = sets.create("Set");
    sets.saveTracks(id, ["a", "b"]);
    const service = await startup(sets, [], []);
    expect(sets.get(id)?.trackIds).toEqual(["a", "b"]);
    expect(service.getStatus().state).toBe("error");
  });
});
