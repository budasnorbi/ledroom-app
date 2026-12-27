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
    effect: { ...DEFAULT_WLED_EFFECT, fx: 1 },
    ...extra
  }) as RegionInput;

/** A region the schema refuses (no effect, no parent). */
const broken = {
  id: "bad",
  songId: "s",
  label: "bad",
  startMs: 0,
  endMs: 1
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
    moved: () => undefined,
    forget: vi.fn(),
    canStream: () => false,
    canStreamAhead: () => false,
    cachedCatalog: () => undefined,
    savedLedCount: () => null,
    takesWindows: () => false,
    segmentOff: vi.fn(),
    segmentsOffNow: vi.fn(async () => {}),
    applySegment: vi.fn(),
    ownSegmentIds: () => [0],
    measuredDelayMs: () => 0,
    onLive: () => () => {},
    onCatalogChanged: () => () => {},
    onSegments: () => () => {},
    onOwnSegmentsChanged: () => () => {},
    setLive: vi.fn(),
    setMuted: vi.fn(),
    isMuted: () => false
  };
}

function service() {
  const timeline = new InMemoryTimelineRepository();
  const wled = fakeWled();
  let found: (d: { host: string; mac: string }) => void = () => {};
  const discovery = {
    onFound: (listener: typeof found) => {
      found = listener;
      return () => {};
    }
  } as unknown as WledDiscovery;
  const client = wled as unknown as WledClient;
  const led = new LedService(
    new TransportService(),
    timeline,
    client,
    discovery,
    new LayerSegments(client)
  );
  return { led, timeline, wled, discover: (d: { host: string; mac: string }) => found(d) };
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

describe("LedService: the scene's strips", () => {
  const second = { ...strip, name: "second", host: "10.0.0.10" };
  const catalogOf = (ledCount: number) => ({
    effects: ["Solid", "Fest Comet"],
    ledCount,
    segments: [{ id: 0, start: 0, stop: ledCount, name: "" }]
  });

  /** Two strips of 60 LEDs, whose firmware can show a window of the canvas or not. */
  function scene(windows = true) {
    const { led, wled } = service();
    Object.assign(wled, { cachedCatalog: () => catalogOf(60), takesWindows: () => windows });
    const a = led.upsertDevice({ ...strip, ...placed });
    const b = led.upsertDevice({ ...second, ...placed });
    return { led, wled, a, b };
  }
  const effect = { ...DEFAULT_WLED_EFFECT, fx: 1, clock: true, period: 4 };
  const windowsSent = (wled: ReturnType<typeof fakeWled>) =>
    Object.fromEntries(wled.applySegment.mock.calls.map((c) => [c[0].host, c[3].window]));

  it("a controller removed and added back plays the show again", () => {
    const { led, wled } = service();
    const old = led.upsertDevice({ ...strip, ...placed });
    led.upsertRegion(region("a", 0));
    led.deleteDevice(old.id);
    expect(led.listRegions("s")).toHaveLength(1);
    led.upsertDevice({ ...strip, ...placed });
    led.loadSong("s", {
      startOffsetMs: 0,
      bpm: 120,
      totalBeats: 0,
      beats: [],
      encoderDelayMs: 0
    });
    led.previewAt(500);
    expect(wled.applySegment).toHaveBeenCalledTimes(1);
  });

  it("sends every strip its window of the canvas, in the stage's order", () => {
    const { led, wled, a, b } = scene();
    led.preview({ effect, spread: "flow" });
    expect(windowsSent(wled)).toEqual({
      [a.host]: { from: 0, to: 60, total: 120 },
      [b.host]: { from: 60, to: 120, total: 120 }
    });

    led.orderDevices([b.id, a.id]);
    expect(led.listDevices().map((d) => d.id)).toEqual([b.id, a.id]);
    wled.applySegment.mockClear();
    led.preview({ effect, spread: "step" });
    expect(windowsSent(wled)).toEqual({
      [b.host]: { from: 0, to: 1, total: 2 },
      [a.host]: { from: 1, to: 2, total: 2 }
    });
  });

  it("a flipped strip shows its window backwards, or plays its own effect backwards", () => {
    const { led, wled, b } = scene();
    led.upsertDevice({ ...b, flip: true });
    led.preview({ effect, spread: "flow" });
    expect(windowsSent(wled)[b.host]).toEqual({ from: 120, to: 60, total: 120 });
    wled.applySegment.mockClear();
    led.preview({ effect });
    expect(wled.applySegment.mock.calls.map((c) => [c[3].window, c[3].reverse])).toEqual([
      [undefined, false],
      [undefined, true]
    ]);
  });

  it("a strip that is off keeps the canvas as long as it was when last read", () => {
    const { led, wled, a, b } = scene();
    Object.assign(wled, {
      cachedCatalog: (host: string) => (host === b.host ? catalogOf(60) : undefined),
      savedLedCount: () => 100
    });
    led.preview({ effect, spread: "flow" });
    expect(windowsSent(wled)[b.host]).toEqual({ from: 100, to: 160, total: 160 });
    expect(windowsSent(wled)[a.host]).toBeUndefined();
  });

  it("a stage edited while paused shows on the strips right away", () => {
    const { led, wled, a, b } = scene();
    led.preview({ effect, spread: "flow" });
    wled.applySegment.mockClear();
    led.orderDevices([b.id, a.id]);
    expect(windowsSent(wled)).toEqual({
      [b.host]: { from: 0, to: 60, total: 120 },
      [a.host]: { from: 60, to: 120, total: 120 }
    });
    // nothing previewed any more: an edit sends nothing
    led.endPreview();
    wled.applySegment.mockClear();
    led.orderDevices([a.id, b.id]);
    expect(wled.applySegment).not.toHaveBeenCalled();
  });

  it("a region previewed while paused shows on the strips of a stage picked then", () => {
    const { led, wled } = scene();
    const [room] = led.listStages().stages;
    led.createStage("Club");
    const club = led.listStages().activeId;
    led.upsertDevice({ ...strip, name: "club", host: "10.0.0.20", ...placed });
    led.selectStage(room.id);
    led.preview({ effect });
    wled.applySegment.mockClear();
    led.selectStage(club);
    expect(wled.applySegment.mock.calls.map((c) => c[0].host)).toEqual(["10.0.0.20"]);
  });

  it("a strip of another stage is followed to its new address", () => {
    const { led, discover } = service();
    const a = led.upsertDevice({ ...strip, ...placed, mac: "aa" });
    const [room] = led.listStages().stages;
    led.createStage("Club");
    discover({ host: "10.0.0.77", mac: "aa" });
    expect(led.listDevices()).toEqual([]); // still not on this stage
    led.selectStage(room.id);
    expect(led.listDevices()).toMatchObject([{ id: a.id, host: "10.0.0.77" }]);
  });

  it("asks for every live picture again when the addresses shift by one", () => {
    const { led, wled, discover } = service();
    const a = led.upsertDevice({ ...strip, ...placed, host: "10.0.0.10", mac: "aa" });
    const b = led.upsertDevice({ ...strip, ...placed, host: "10.0.0.11", mac: "bb" });
    led.setLiveDevices([a.id, b.id]);
    discover({ host: "10.0.0.11", mac: "aa" });
    wled.setLive.mockClear();
    discover({ host: "10.0.0.12", mac: "bb" }); // closes 10.0.0.11, which is a's now
    expect(wled.setLive).toHaveBeenCalledWith("10.0.0.11", true);
    expect(wled.setLive).toHaveBeenCalledWith("10.0.0.12", true);
  });

  it("an old firmware plays the whole effect", () => {
    const { led, wled, a, b } = scene(false);
    led.preview({ effect, spread: "flow" });
    expect(windowsSent(wled)).toEqual({ [a.host]: undefined, [b.host]: undefined });
  });

  it("an unknown strip in a new order is left out, a missing one keeps its place", () => {
    const { led, a, b } = scene();
    led.orderDevices([b.id, "gone", b.id]);
    expect(led.listDevices().map((d) => d.id)).toEqual([a.id, b.id]);
  });
});

describe("LedService: strips removed, moved and added again", () => {
  const grid = { startOffsetMs: 0, bpm: 120, totalBeats: 0, beats: [], encoderDelayMs: 0 };

  it("switches a strip off that leaves the stage while it shows something", () => {
    const { led, wled } = service();
    led.upsertDevice({ ...strip, ...placed });
    led.upsertRegion(region("a", 0));
    led.loadSong("s", grid);
    led.previewAt(500);
    led.createStage("Club");
    expect(wled.segmentsOffNow).toHaveBeenCalledWith("10.0.0.9", [0]);
  });

  it("a deleted region goes off the paused strips", () => {
    const { led, wled } = service();
    led.upsertDevice({ ...strip, ...placed });
    led.upsertRegion(region("a", 0));
    led.loadSong("s", grid);
    led.previewAt(500);
    wled.segmentOff.mockClear();
    led.deleteRegion("a");
    expect(wled.segmentOff).toHaveBeenCalledTimes(1);
  });

  it("another strip at a known strip's old address is a new one", () => {
    const { led } = service();
    const a = led.upsertDevice({ ...strip, ...placed, mac: "aa" });
    const b = led.upsertDevice({ ...strip, ...placed, mac: "bb" });
    expect(b.id).not.toBe(a.id);
  });

  it("an address typed in by hand drops the MAC, so discovery doesn't undo it", () => {
    const { led } = service();
    const a = led.upsertDevice({ ...strip, ...placed, mac: "aa" });
    expect(led.upsertDevice({ ...a, host: "10.0.0.77", mac: null }).mac).toBeNull();
  });

  it("added to a second stage, a strip keeps its offset and variation", () => {
    const { led } = service();
    const variation = { mirror: true };
    led.upsertDevice({ ...strip, ...placed, latencyMs: 40, idle: "keep", variation });
    led.createStage("Club");
    const again = led.upsertDevice({ ...strip, ...placed });
    expect(again).toMatchObject({ latencyMs: 40, idle: "keep", variation });
  });

  it("a removed strip put back is in its groups again, without those deleted since", () => {
    const { led } = service();
    const a = led.upsertDevice({ ...strip, ...placed });
    led.saveStripGroups([{ id: "g", name: "G" }], [], { [a.id]: ["g"] });
    const [removed] = led.listDevices();
    led.deleteDevice(a.id);
    led.upsertDevice({ ...removed, groups: ["g", "gone"] });
    expect(led.listDevices()[0].groups).toEqual(["g"]);
  });

  it("a strip without the state stream plays flipped and varied too", () => {
    const { led, wled } = service();
    led.upsertDevice({ ...strip, ...placed, flip: true, variation: { swapColors: true } });
    const col = [
      [255, 0, 0],
      [0, 0, 0],
      [0, 0, 255]
    ] as never;
    led.upsertRegion(region("a", 0, { effect: { ...DEFAULT_WLED_EFFECT, col } }));
    led.loadSong("s", grid);
    led.play(100);
    led.stop();
    const [, , effect, opts] = wled.applySegment.mock.calls[0];
    expect(effect.col[0]).toEqual([0, 0, 255]);
    expect(opts.reverse).toBe(true);
  });

  it("a strip without the state stream turns around at once when its object's line is flipped", () => {
    const { led, wled } = service();
    const catalog = { effects: ["Solid"], ledCount: 60, segments: [{ id: 0, start: 0, stop: 60 }] };
    Object.assign(wled, { cachedCatalog: () => catalog, takesWindows: () => false });
    const { id } = led.upsertDevice({ ...strip, ...placed });
    const object = (flip: boolean) =>
      [
        {
          id: "o",
          name: "O",
          x: 0,
          y: 0,
          rotation: 0,
          lines: [{ deviceId: id, start: 0, count: 60, turn: 0, flip }]
        }
      ] as never;
    led.saveStageObjects(object(false));
    led.upsertRegion(region("a", 0));
    led.loadSong("s", grid);
    const reversed = () => wled.applySegment.mock.calls.map(([, , , opts]) => !!opts.reverse);
    vi.useFakeTimers();
    try {
      led.play(100);
      vi.advanceTimersByTime(50);
      led.saveStageObjects(object(false)); // nothing changed: not sent again
      vi.advanceTimersByTime(50);
      expect(reversed()).toEqual([false]);
      led.saveStageObjects(object(true));
      vi.advanceTimersByTime(50);
      expect(reversed()).toEqual([false, true]);
      led.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("LedService: strip groups", () => {
  const LEFT = { id: "left", name: "Left wall" };
  /** A controller with two walls (WLED segments) in an object, and a strip on its own. */
  function room() {
    const { led, wled } = service();
    const catalog = (host: string) => ({
      effects: ["Solid", "Fest Comet"],
      ledCount: 60,
      segments:
        host === strip.host
          ? [
              { id: 0, start: 0, stop: 20, name: "" },
              { id: 1, start: 20, stop: 60, name: "" }
            ]
          : [{ id: 0, start: 0, stop: 60, name: "" }]
    });
    Object.assign(wled, {
      cachedCatalog: catalog,
      ownSegmentIds: (host: string) => catalog(host).segments.map((s) => s.id),
      takesWindows: () => true
    });
    const walls = led.upsertDevice({ ...strip, ...placed });
    const desk = led.upsertDevice({ ...strip, ...placed, name: "desk", host: "10.0.0.10" });
    const line = (start: number, count: number, groups?: string[]) => ({
      deviceId: walls.id,
      start,
      count,
      turn: 0,
      groups
    });
    const object = { id: "o", name: "Room", x: 0, y: 0, rotation: 0 };
    led.saveStripGroups([LEFT], [{ ...object, lines: [line(0, 20), line(20, 40, [LEFT.id])] }], {
      [desk.id]: [LEFT.id]
    });
    const lit = () => wled.applySegment.mock.calls.map((c) => [c[0].host, c[1], c[3].window]);
    return { led, wled, walls, desk, lit };
  }
  const effect = { ...DEFAULT_WLED_EFFECT, fx: 1, clock: true, period: 4 };

  it("a region for a group lights its strips only, over a canvas of their own", () => {
    const { led, walls, desk, lit } = room();
    led.preview({ effect, spread: "flow", stripGroup: LEFT.id });
    expect(lit()).toEqual([
      [walls.host, 1, { from: 0, to: 40, total: 100 }],
      [desk.host, 0, { from: 40, to: 100, total: 100 }]
    ]);
  });

  it("a paused layer whose overlay segments can't be set up is tried once, not forever", async () => {
    const { led, wled } = room();
    led.upsertRegion(region("all", 0));
    led.upsertRegion(region("left", 0, { layer: 1, stripGroup: LEFT.id }));
    const setUp = vi.fn();
    Object.assign(wled, { getCatalog: setUp.mockRejectedValue(new Error("off")) });
    led.loadSong("s", { startOffsetMs: 0, bpm: 120, totalBeats: 0, beats: [], encoderDelayMs: 0 });
    led.previewAt(500);
    await new Promise((resolve) => setTimeout(resolve, 10));
    // the base on all three segments, without the layer
    expect(wled.applySegment).toHaveBeenCalledTimes(3);
    expect(setUp).toHaveBeenCalledTimes(2); // once per strip
  });

  it("a paused layer is sent again once per strip that got its overlay, not twice as often for each", async () => {
    const { led, wled } = service();
    for (let i = 1; i <= 8; i++)
      led.upsertDevice({ ...strip, ...placed, name: `s${i}`, host: `10.0.0.${i}` });
    const segments = [{ id: 0, start: 0, stop: 60, name: "" }];
    Object.assign(wled, {
      // each strip answers when it answers
      getCatalog: async ({ host }: { host: string }) => {
        await new Promise((resolve) => setTimeout(resolve, 5 * Number(host.split(".")[3])));
        return { effects: ["Solid"], segments, maxSegments: 16 };
      },
      setLayerSegments: () => true
    });
    led.loadSong("s", { startOffsetMs: 0, bpm: 120, totalBeats: 0, beats: [], encoderDelayMs: 0 });
    led.upsertRegion(region("base", 0));
    led.upsertRegion(region("layer", 0, { layer: 1 }));
    const sent = vi.spyOn(led, "previewAt");
    led.previewAt(500);
    await vi.waitFor(
      () =>
      expect(wled.applySegment.mock.calls.filter((c) => c[1] === 1 && c[0].host === "10.0.0.8")).not.toEqual([]) // prettier-ignore
    );
    expect(sent.mock.calls.length).toBeLessThanOrEqual(1 + 8);
    // every strip ends with its base and its layer
    const last = wled.applySegment.mock.calls.slice(-16).map((c) => `${c[0].host} ${c[1]}`);
    expect(new Set(last).size).toBe(16);
  });

  it("an edit of the strip keeps its groups; a group without strips here plays on all", () => {
    const { led, wled, desk } = room();
    led.upsertDevice({ ...desk, groups: undefined, name: "booth" });
    expect(led.listDevices()[1]).toMatchObject({ name: "booth", groups: [LEFT.id] });
    expect(led.getStripGroups()).toEqual([{ ...LEFT, onStage: true }]);

    // the group's name is known on every stage, its strips are not
    led.createStage("Club");
    led.upsertDevice({ ...strip, ...placed });
    expect(led.getStripGroups()).toEqual([{ ...LEFT, onStage: false }]);
    led.preview({ effect, stripGroup: LEFT.id });
    expect(wled.applySegment).toHaveBeenCalledTimes(2);

    // deleted here: gone from the first stage's strips too
    led.saveStripGroups([], [], {});
    led.selectStage("default");
    expect(led.listDevices()[1].groups).toEqual([]);
    wled.applySegment.mockClear();
    led.preview({ effect, stripGroup: LEFT.id });
    expect(wled.applySegment).toHaveBeenCalledTimes(3);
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
    led.upsertRegion(region("a", 0));
    const reads = vi.spyOn(timeline, "listRegions");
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

  it("keeps the effect of a region saved with its number from an earlier list (undo, paste)", () => {
    const { led } = withStrip(["Solid", "Fest Bump", "Fest Strobe"]);
    const old = region("a", 0);
    led.upsertRegion({ ...old, effect: { ...old.effect, fx: 1, fxName: "Fest Strobe" } });
    expect(led.listRegions("s")[0].effect).toMatchObject({ fx: 2, fxName: "Fest Strobe" });
    // another effect picked in the editor comes without a name
    led.upsertRegion({ ...old, effect: { ...old.effect, fx: 1, fxName: undefined } });
    expect(led.listRegions("s")[0].effect).toMatchObject({ fx: 1, fxName: "Fest Bump" });
  });

  it("names a region saved while the effect list was not loaded on the next sync", async () => {
    const { led, device, setLoaded } = withStrip(["Solid", "Fest Strobe"]);
    await led.getCatalog(device.id);
    setLoaded(false);
    led.upsertRegion(region("late", 0));
    expect(led.listRegions("s")[0].effect.fxName).toBeUndefined();

    setLoaded(true);
    await led.getCatalog(device.id); // the same list as before
    expect(led.listRegions("s")[0].effect.fxName).toBe("Fest Strobe");
  });

  it("follows the new first strip's effect list when the order changes", () => {
    const lists: Record<string, string[]> = {
      "10.0.0.9": ["Solid", "Fest Strobe"],
      "10.0.0.10": ["Solid", "Fest Bump", "Fest Strobe"]
    };
    const { led, wled } = service();
    Object.assign(wled, {
      cachedCatalog: (host: string) => ({ effects: lists[host], segments: [] })
    });
    const a = led.upsertDevice({ ...strip, ...placed });
    const b = led.upsertDevice({ ...strip, ...placed, name: "b", host: "10.0.0.10" });
    led.upsertRegion(region("a", 0));
    const told: string[] = [];
    led.onCatalogChanged((id) => told.push(id));
    led.orderDevices([b.id, a.id]);
    expect(led.listRegions("s")[0].effect).toMatchObject({ fx: 2, fxName: "Fest Strobe" });
    expect(told).toEqual([b.id]);
    // each strip plays it under its own number
    const { effect } = led.listRegions("s")[0];
    expect([led.effectFor(a, effect).fx, led.effectFor(b, effect).fx]).toEqual([1, 2]);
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

  it("gives overlays free ids, not one of the strip's own after a segment was deleted", async () => {
    const wled = {
      ...fakeWled(),
      getCatalog: async () => ({
        segments: [
          { id: 0, start: 0, stop: 100, name: "" },
          { id: 2, start: 110, stop: 300, name: "" }
        ],
        maxSegments: 32
      }),
      setLayerSegments: vi.fn()
    } as unknown as WledClient;
    const overlays = new LayerSegments(wled);
    overlays.ensure({ id: "d", host: "10.0.0.9" } as WledDevice, "LEDroom layer 2");
    await overlays.idle("10.0.0.9");
    expect([0, 2].map((id) => overlays.get("10.0.0.9", "LEDroom layer 2", id))).toEqual([1, 3]);
  });
});

describe("LedService stages", () => {
  const club = { ...strip, name: "club", host: "10.0.0.20" };

  it("plays on the active stage's strips only, and a strip can be on several stages", () => {
    const { led, wled } = service();
    const room = led.upsertDevice({ ...strip, ...placed });
    led.upsertRegion(region("own", 0));
    led.saveStageObjects([]);

    const stage = led.createStage("Club");
    expect(led.listStages().activeId).toBe(stage.id);
    expect(led.listDevices()).toEqual([]);
    expect(wled.forget).toHaveBeenCalledWith("10.0.0.9");

    const c = led.upsertDevice({ ...club, ...placed });
    // the room strip added by its address is itself again, not a copy
    expect(led.upsertDevice({ ...strip, ...placed }).id).toBe(room.id);
    expect(
      led
        .listDevices()
        .map((d) => d.id)
        .sort()
    ).toEqual([room.id, c.id].sort());

    // off this stage only: the room stage still has it
    led.deleteDevice(room.id);
    expect(led.listDevices().map((d) => d.id)).toEqual([c.id]);
    led.selectStage("default");
    expect(led.listDevices().map((d) => d.id)).toEqual([room.id]);

    led.deleteStage(stage.id);
    expect(led.listStages().stages.map((s) => s.name)).toEqual(["Stage"]);
    expect(() => led.deleteStage("default")).toThrow();
  });

  it("starts with one stage holding every strip and the objects saved before stages", () => {
    const { led, timeline } = service();
    const line = { deviceId: "d", start: 0, count: 1, turn: 0 };
    timeline.saveAppData("stageObjects", [
      { id: "o", name: "Room", x: 0, y: 0, rotation: 0, lines: [line] }
    ]);
    expect(led.getStageObjects().map((o) => o.id)).toEqual(["o"]);
    expect(led.listStages()).toEqual({
      activeId: "default",
      stages: [{ id: "default", name: "Stage" }]
    });
  });
});

describe("LedService stage placements", () => {
  it("a strip on two stages keeps its own place on each", () => {
    const { led } = service();
    const room = led.upsertDevice({ ...strip, x: 100, y: 200, rotation: 0 });
    led.createStage("Club");
    const moved = led.upsertDevice({ ...strip, x: 500, y: 50, rotation: 90 });
    expect(moved).toMatchObject({ id: room.id, x: 500, y: 50, rotation: 90 });
    expect(led.listDevices()[0]).toMatchObject({ x: 500, y: 50, rotation: 90 });

    led.selectStage("default");
    expect(led.listDevices()[0]).toMatchObject({ x: 100, y: 200, rotation: 0 });
  });
});

describe("LedService with the show off (Off / Stage only)", () => {
  const grid = {
    startOffsetMs: 0,
    bpm: 120,
    totalBeats: 8,
    beats: Array.from({ length: 8 }, (_, i) => ({
      beatWithinBar: (i % 4) + 1,
      bpm: 120,
      offsetMs: i * 500
    })),
    encoderDelayMs: 0
  };

  function playAndStop(enabled: boolean) {
    const { led, wled } = service();
    led.upsertDevice({ ...strip, ...placed });
    led.upsertRegion(region("r", 0));
    led.loadSong("s", grid);
    led.setEnabled(enabled);
    led.play(0);
    led.stop();
    return wled;
  }

  it("stop leaves the strips alone: nothing was sent, so nothing is switched off", () => {
    const wled = playAndStop(false);
    expect(wled.applySegment).not.toHaveBeenCalled();
    expect(wled.segmentOff).not.toHaveBeenCalled();
  });

  it("switches off an effect kept after its region, but nothing the show never lit", () => {
    const { led, wled } = service();
    led.upsertDevice({ ...strip, ...placed, idle: "keep" });
    led.upsertRegion(region("r", 0));
    led.loadSong("s", grid);
    const after = led.listRegions("s")[0].endMs + 100;
    led.play(after); // nothing on air, nothing lit
    led.setEnabled(false);
    expect(wled.segmentOff).not.toHaveBeenCalled();
    led.setEnabled(true);
    led.seek(0);
    led.seek(after); // the region is over: its effect is kept
    expect(wled.segmentOff).not.toHaveBeenCalled();
    led.setEnabled(false);
    expect(wled.segmentOff).toHaveBeenCalledTimes(1);
    led.stop();
  });

  it("a kept effect goes off with the pause, not later when the strip may be lent again", async () => {
    const { led, wled } = service();
    led.upsertDevice({ ...strip, ...placed, idle: "keep" });
    led.upsertRegion(region("r", 0));
    led.loadSong("s", grid);
    led.play(0);
    led.seek(led.listRegions("s")[0].endMs + 100);
    led.pause();
    expect(wled.segmentOff).toHaveBeenCalledTimes(1);
    await led.shutdown();
    expect(wled.segmentsOffNow).not.toHaveBeenCalled();
  });

  it("a still frame left over at play goes off with the show on a strip that keeps effects", () => {
    const { led, wled } = service();
    led.upsertDevice({ ...strip, ...placed, idle: "keep" });
    led.upsertRegion(region("r", 0));
    led.loadSong("s", grid);
    led.previewAt(500);
    led.deleteRegion("r");
    led.previewAt(500);
    led.upsertRegion(region("r", 0));
    led.previewAt(500);
    led.upsertRegion({ ...region("r", 0), startMs: 5000, endMs: 6000 });
    led.play(500);
    wled.segmentOff.mockClear();
    led.stop();
    expect(wled.segmentOff).toHaveBeenCalledTimes(1);
  });

  it("with the show on, stop switches off what playback lit", () => {
    expect(playAndStop(true).segmentOff).toHaveBeenCalled();
  });
});

describe("LedService.saveRegions (one edit of the timeline)", () => {
  it("saves regions and deletions in one transaction, and playback has them", () => {
    const { led, timeline } = service();
    timeline.replaceRegions("s", [region("a", 0), region("gone", 5000)]);
    led.loadSong("s", { startOffsetMs: 0, bpm: 120, totalBeats: 0, beats: [], encoderDelayMs: 0 });
    const transaction = vi.spyOn(timeline, "inTransaction");
    led.saveRegions([region("b", 500, { endMs: 1000 }), region("a", 0, { endMs: 500 })], ["gone"]);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(led.listRegions("s").map((r) => [r.id, r.startMs, r.endMs])).toEqual([
      ["a", 0, 500],
      ["b", 500, 1000]
    ]);
  });
});
