import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import type { RegionInput, WledDevice } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import type { WledClient } from "@backend/nest/features/led/wled.client";
import type { WledDiscovery } from "@backend/nest/features/led/wled.discovery";
import { describe, expect, it, vi } from "vitest";

const region = (id: string | undefined, startMs: number, extra: object = {}): RegionInput =>
  ({
    id,
    songId: "s",
    label: id ?? "new",
    startMs,
    endMs: startMs + 1000,
    deviceId: "d",
    segId: 0,
    effect: { ...DEFAULT_WLED_EFFECT, fx: 1 },
    ...extra
  }) as RegionInput;

/** A region the schema refuses (no effect, no parent). */
const broken = {
  id: "bad",
  songId: "s",
  label: "bad",
  startMs: 0,
  endMs: 1,
  deviceId: "d",
  segId: 0
};

describe("TimelineRepository.replaceRegions (in memory)", () => {
  it("replaces the song's regions and leaves other songs alone", () => {
    const repo = new InMemoryTimelineRepository();
    repo.upsertRegion(region("old", 0));
    repo.upsertRegion({ ...region("other", 0), songId: "t" });

    const stored = repo.replaceRegions("s", [region("a", 0), region(undefined, 2000)]);

    expect(stored).toHaveLength(2);
    expect(stored[1].id).toBeTruthy();
    expect(repo.listRegions("s").map((r) => r.startMs)).toEqual([0, 2000]);
    expect(repo.getRegion("old")).toBeNull();
    expect(repo.listRegions("t").map((r) => r.id)).toEqual(["other"]);
  });

  it("files every region under the song it replaces", () => {
    const repo = new InMemoryTimelineRepository();
    repo.replaceRegions("s", [{ ...region("a", 0), songId: "elsewhere" }]);
    expect(repo.listRegions("s").map((r) => r.id)).toEqual(["a"]);
    expect(repo.listRegions("elsewhere")).toEqual([]);
  });

  it("keeps the old regions when one of the new ones is invalid", () => {
    const repo = new InMemoryTimelineRepository();
    repo.upsertRegion(region("old", 0));

    expect(() =>
      repo.replaceRegions("s", [region("a", 0), broken as unknown as RegionInput])
    ).toThrow();

    expect(repo.listRegions("s").map((r) => r.id)).toEqual(["old"]);
  });

  it("an empty list clears the song", () => {
    const repo = new InMemoryTimelineRepository();
    repo.upsertRegion(region("old", 0));
    expect(repo.replaceRegions("s", [])).toEqual([]);
    expect(repo.countRegionsBySong()).toEqual({});
  });
});

/** A WLED client that only records what the service asks of it. */
function fakeWled() {
  return {
    connect: vi.fn(),
    forget: vi.fn(),
    canStream: () => false,
    cachedCatalog: () => undefined,
    segmentOff: vi.fn(),
    applySegment: vi.fn(),
    measuredDelayMs: () => 0,
    onLive: () => () => {},
    onCatalogChanged: () => () => {},
    onSegments: () => () => {},
    setLive: vi.fn(),
    setMuted: vi.fn(),
    isMuted: () => false
  };
}

function service() {
  const timeline = new InMemoryTimelineRepository();
  const wled = fakeWled();
  const discovery = { onFound: () => () => {} } as unknown as WledDiscovery;
  const client = wled as unknown as WledClient;
  const led = new LedService(
    new TransportService(),
    timeline,
    client,
    discovery,
    new LayerSegments(client)
  );
  return { led, timeline, wled };
}

const strip = { name: "strip", host: "10.0.0.9", mac: null, latencyMs: 0, idle: "off" as const };
const placed = { x: null, y: null, rotation: 0 };

describe("LedService.replaceSongRegions (a generated show saved by the batch)", () => {
  it("saves the new show and reports how many regions it has", () => {
    const { led, timeline } = service();
    timeline.upsertRegion(region("old", 0));
    expect(led.replaceSongRegions("s", [region("a", 0), region("b", 1000)])).toBe(2);
    expect(led.listRegions("s").map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("never leaves a song with half a show: an invalid region keeps the old one", () => {
    const { led } = service();
    led.replaceSongRegions("s", [region("old1", 0), region("old2", 1000)]);

    expect(() =>
      led.replaceSongRegions("s", [region("a", 0), broken as unknown as RegionInput])
    ).toThrow();

    expect(led.listRegions("s").map((r) => r.id)).toEqual(["old1", "old2"]);
    expect(led.countRegionsBySong()).toEqual({ s: 2 });
  });

  it("keeps linked copies with their original", () => {
    const { led } = service();
    led.replaceSongRegions("s", [
      region("parent", 0),
      {
        id: "child",
        songId: "s",
        startMs: 4000,
        endMs: 5000,
        deviceId: "d",
        segId: 0,
        parentId: "parent"
      }
    ] as RegionInput[]);
    const child = led.listRegions("s").find((r) => r.id === "child");
    expect(child?.parentId).toBe("parent");
    expect(child?.effect.fx).toBe(1);
  });
});

describe("LedService devices", () => {
  it("stops the live view of a deleted device, so a later one doesn't inherit it", () => {
    const { led, wled } = service();
    const device: WledDevice = led.upsertDevice({ ...strip, ...placed });
    led.setLiveDevices([device.id]);
    expect(wled.setLive).toHaveBeenCalledWith("10.0.0.9", true);

    led.deleteDevice(device.id);
    expect(wled.forget).toHaveBeenCalledWith("10.0.0.9");

    // the id is no longer claimed: clearing the live devices sends nothing for it
    wled.setLive.mockClear();
    led.setLiveDevices([]);
    expect(wled.setLive).not.toHaveBeenCalled();
  });

  it("keeps the MAC learnt by discovery when an edit comes without it", () => {
    const { led } = service();
    const device = led.upsertDevice({ ...strip, ...placed, mac: "aabbcc" });
    const edited = led.upsertDevice({ ...device, mac: undefined, name: "renamed" });
    expect(edited.mac).toBe("aabbcc");
    expect(led.listDevices()[0].name).toBe("renamed");
  });
});

describe("LedService: regions of a strip that is removed", () => {
  const second = { ...strip, name: "second", host: "10.0.0.10" };

  it("regions for all strips go on with another strip", () => {
    const { led, wled } = service();
    const a = led.upsertDevice({ ...strip, ...placed });
    const b = led.upsertDevice({ ...second, ...placed });
    led.upsertRegion(region("all", 0, { deviceId: a.id, allStrips: true }));
    led.upsertRegion(region("own", 2000, { deviceId: a.id }));
    led.upsertRegion(region("other", 4000, { deviceId: b.id }));
    const told: string[] = [];
    led.onCatalogChanged((id) => told.push(id));

    led.deleteDevice(a.id);

    const byId = Object.fromEntries(led.listRegions("s").map((r) => [r.id, r.deviceId]));
    // the region for that strip alone keeps naming it: the user gives it another strip
    expect(byId).toEqual({ all: b.id, own: a.id, other: b.id });
    // the renderer takes the regions again instead of saving its old copies back
    expect(told).toEqual([b.id]);
    expect(wled.forget).toHaveBeenCalledWith("10.0.0.9");
  });

  it("a controller removed and added back gets its regions again", () => {
    const { led } = service();
    const old = led.upsertDevice({ ...strip, ...placed });
    led.upsertRegion(region("own", 0, { deviceId: old.id }));
    led.upsertRegion(region("all", 2000, { deviceId: old.id, allStrips: true }));
    led.upsertRegion(region("unassigned", 4000, { deviceId: "" }));

    led.deleteDevice(old.id);
    // nothing to move them to: they wait
    expect(led.listRegions("s").map((r) => r.deviceId)).toEqual([old.id, old.id, ""]);

    const back = led.upsertDevice({ ...strip, ...placed });
    expect(back.id).not.toBe(old.id);
    expect(led.listRegions("s").map((r) => r.deviceId)).toEqual([back.id, back.id, back.id]);
  });

  it("linked copies move with the rest and keep their original", () => {
    const { led } = service();
    const old = led.upsertDevice({ ...strip, ...placed });
    led.replaceSongRegions("s", [
      region("parent", 0, { deviceId: old.id }),
      {
        id: "child",
        songId: "s",
        startMs: 4000,
        endMs: 5000,
        deviceId: old.id,
        segId: 0,
        parentId: "parent"
      }
    ] as RegionInput[]);
    led.deleteDevice(old.id);
    const back = led.upsertDevice({ ...strip, ...placed });
    const child = led.listRegions("s").find((r) => r.id === "child");
    expect(child).toMatchObject({ deviceId: back.id, parentId: "parent" });
  });

  it("a second strip takes nothing over, and editing a strip moves nothing", () => {
    const { led } = service();
    const a = led.upsertDevice({ ...strip, ...placed });
    led.upsertRegion(region("gone", 0, { deviceId: "removed-long-ago" }));
    led.upsertDevice({ ...second, ...placed });
    led.upsertDevice({ ...a, name: "renamed" });
    expect(led.listRegions("s")[0].deviceId).toBe("removed-long-ago");
  });
});

describe("LedService: regions follow their effect by name", () => {
  /** A service whose strip has effect list `names` (changeable), loaded or not yet. */
  function withStrip(names: string[]) {
    const timeline = new InMemoryTimelineRepository();
    const catalog = { effects: names, fxdata: [], palettes: [], segments: [] };
    let loaded = true;
    const wled = {
      ...fakeWled(),
      cachedCatalog: () => (loaded ? catalog : undefined),
      getCatalog: async () => catalog
    };
    const client = wled as unknown as WledClient;
    const led = new LedService(
      new TransportService(),
      timeline,
      client,
      { onFound: () => () => {} } as unknown as WledDiscovery,
      new LayerSegments(client)
    );
    const device = led.upsertDevice({ ...strip, ...placed });
    return {
      led,
      timeline,
      device,
      catalog,
      setLoaded: (v: boolean) => (loaded = v)
    };
  }

  it("re-reads the library only when the strip's effect list changed", async () => {
    const { led, timeline, device, catalog } = withStrip(["Solid", "Fest Strobe", "Fest Bump"]);
    led.upsertRegion(region("a", 0, { deviceId: device.id }));
    const reads = vi.spyOn(timeline, "listRegions");
    await led.getCatalog(device.id);
    expect(reads).toHaveBeenCalled();

    reads.mockClear();
    await led.getCatalog(device.id);
    await led.getCatalog(device.id);
    expect(reads).not.toHaveBeenCalled();

    // new firmware: Fest Strobe moved from 1 to 2
    catalog.effects = ["Solid", "Fest Bump", "Fest Strobe"];
    const commits = vi.spyOn(timeline, "inTransaction");
    await led.getCatalog(device.id);
    expect(led.listRegions("s")[0].effect).toMatchObject({ fx: 2, fxName: "Fest Strobe" });
    // every region saved in one commit
    expect(commits).toHaveBeenCalledTimes(1);
  });

  it("names a region saved while the effect list was not loaded on the next sync", async () => {
    const { led, device, setLoaded } = withStrip(["Solid", "Fest Strobe"]);
    await led.getCatalog(device.id);
    setLoaded(false);
    led.upsertRegion(region("late", 0, { deviceId: device.id }));
    expect(led.listRegions("s")[0].effect.fxName).toBeUndefined();

    setLoaded(true);
    await led.getCatalog(device.id); // the same list as before
    expect(led.listRegions("s")[0].effect.fxName).toBe("Fest Strobe");
  });

  it("checks regions moved over from a removed strip against their new strip's list", async () => {
    const { led, device, setLoaded } = withStrip(["Solid", "Fest Strobe"]);
    await led.getCatalog(device.id);
    const other = led.upsertDevice({ ...strip, ...placed, name: "b", host: "10.0.0.10" });
    setLoaded(false); // the removed strip's list was never loaded: saved without a name
    led.upsertRegion(region("all", 0, { deviceId: other.id, allStrips: true }));
    setLoaded(true);
    led.deleteDevice(other.id); // its region for all strips goes on with the first one
    await led.getCatalog(device.id);
    expect(led.listRegions("s")[0]).toMatchObject({ deviceId: device.id });
    expect(led.listRegions("s")[0].effect.fxName).toBe("Fest Strobe");
  });
});

describe("LayerSegments", () => {
  it("does not set up overlay segments from the saved effect list of an unreachable strip", async () => {
    const setLayerSegments = vi.fn();
    const wled = {
      ...fakeWled(),
      getCatalog: async () => ({
        offline: true,
        segments: [{ id: 0, start: 0, stop: 144, name: "" }],
        maxSegments: 32
      }),
      setLayerSegments
    } as unknown as WledClient;
    const overlays = new LayerSegments(wled);
    const device = { id: "d", host: "10.0.0.9" } as WledDevice;

    overlays.ensure(device, "LEDroom layer 2");
    await overlays.idle("10.0.0.9");

    expect(setLayerSegments).not.toHaveBeenCalled();
    expect(overlays.get("10.0.0.9", "LEDroom layer 2", 0)).toBeUndefined();
  });
});
