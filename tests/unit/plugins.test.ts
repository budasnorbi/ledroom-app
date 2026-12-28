import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { ShowAutoGenService } from "@backend/nest/features/led/show-auto-gen.service";
import {
  initPlugins,
  PLUGIN_IDS,
  pluginEnabled,
  setPlugin
} from "@backend/nest/features/plugins/plugins";
import { NavidromeSyncService } from "@backend/nest/features/set-builder/navidrome-sync.service";
import { InMemorySetRepository } from "@backend/nest/features/set-builder/set.repository";
import { SetBuilderService } from "@backend/nest/features/set-builder/set-builder.service";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: true, commandLine: { hasSwitch: () => false } },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s: string) => Buffer.from(s),
    decryptStringAsync: async (b: Buffer) => ({ result: b.toString(), shouldReEncrypt: false })
  }
}));
afterEach(() => vi.unstubAllGlobals());

const storeWith = (regions: Record<string, number>, devices: unknown[] = []) => {
  const store = new InMemoryTimelineRepository();
  vi.spyOn(store, "countRegionsBySong").mockReturnValue(regions);
  vi.spyOn(store, "listDevices").mockReturnValue(devices as never);
  return store;
};
const states = (store: InMemoryTimelineRepository) =>
  PLUGIN_IDS.map((id) => pluginEnabled(store, id));

describe("plugins", () => {
  it("start off on a new install, and on where LEDroom was in use", () => {
    const fresh = storeWith({});
    initPlugins(fresh);
    expect(new Set(states(fresh))).toEqual(new Set([false]));
    for (const used of [storeWith({ song: 3 }), storeWith({}, [{}])]) {
      initPlugins(used);
      expect(new Set(states(used))).toEqual(new Set([true]));
    }
  });

  it("stay on after an update where LEDroom was used without strips, for the DJ sets", () => {
    const store = storeWith({});
    store.saveAppData("folders", { rekordboxDir: "C:/rekordbox" });
    store.saveAppData("navidromeServers", { servers: [{ url: "http://nas" }] });
    initPlugins(store);
    expect(pluginEnabled(store, "navidrome")).toBe(true);
  });

  it("keep what the user picked at the next start", () => {
    const store = storeWith({ song: 3 });
    initPlugins(store);
    setPlugin(store, "navidrome", false);
    initPlugins(store);
    expect(pluginEnabled(store, "navidrome")).toBe(false);
    expect(pluginEnabled(store, "show-log")).toBe(true);
  });

  it("show generator off: new songs are left alone, also once it is on again", async () => {
    const store = storeWith({ song: 3 });
    initPlugins(store);
    setPlugin(store, "show-generator", false);
    store.saveAppData("autoShowKnown", ["a"]);
    const service = new ShowAutoGenService(
      { getAnalysedIds: async () => ["a", "new"] } as never,
      store,
      { getDecks: () => [] } as never,
      { isPlaying: () => false } as never
    );
    await (service as unknown as { tick(): Promise<void> }).tick();
    expect(store.getAppData("autoShowKnown")).toEqual(["a", "new"]);
  });

  it("Navidrome off: its server is never asked", async () => {
    const ask = vi.fn(async () => new Response("", { status: 500 }));
    vi.stubGlobal("fetch", ask);
    const store = storeWith({ song: 3 });
    initPlugins(store);
    setPlugin(store, "navidrome", false);
    const service = new NavidromeSyncService(
      { getLibrary: async () => [] } as never,
      new InMemorySetRepository(),
      store
    );
    await service.saveServers([{ url: "http://nas:4533", username: "dj", password: "x" }]);
    await new Promise((r) => setTimeout(r, 30));
    expect(service.getStatus().state).toBe("off");
    expect(ask).not.toHaveBeenCalled();
    setPlugin(store, "navidrome", true);
    service.request(true);
    await vi.waitFor(() => expect(ask).toHaveBeenCalled());
  });

  it("set phases off: the phase playlists are not read", async () => {
    const store = storeWith({ song: 3 });
    initPlugins(store);
    const members = vi.fn(async () => []);
    const rekordbox = { getPlaylistMembers: members, getLibrary: async () => [] } as never;
    const service = new SetBuilderService(rekordbox, store);
    setPlugin(store, "set-phases", false);
    await service.refresh().catch(() => undefined);
    expect(members).not.toHaveBeenCalled();
    setPlugin(store, "set-phases", true);
    await service.refresh().catch(() => undefined);
    expect(members).toHaveBeenCalled();
  });
});
