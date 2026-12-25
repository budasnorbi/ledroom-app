import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import type { RegionInput, WledDevice } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import type { WledClient } from "@backend/nest/features/led/wled.client";
import type { WledDiscovery } from "@backend/nest/features/led/wled.discovery";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const NAMES = ["Solid", "Blink", "Fest Strobe"];
// a fresh object each ask: withEffectName() fills in the catalog entry's defaults on it
const catalogOf = () => ({
  effects: [...NAMES],
  ledCount: 60,
  segments: [{ id: 0, start: 0, stop: 60, name: "" }]
});

const region = (id: string, songId: string, fx: number): RegionInput =>
  ({
    id,
    songId,
    label: id,
    startMs: 0,
    endMs: 1000,
    effect: { ...DEFAULT_WLED_EFFECT, fx }
  }) as RegionInput;

/** A WLED client that only answers the catalog request, caching it like the real one. */
function fakeWled() {
  let cached: ReturnType<typeof catalogOf> | undefined;
  return {
    connect: vi.fn(),
    forget: vi.fn(),
    canStream: () => false,
    canStreamAhead: () => false,
    cachedCatalog: () => cached,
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
    isMuted: () => false,
    getCatalog: async () => (cached = catalogOf())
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
  const device: WledDevice = led.upsertDevice({
    name: "strip",
    host: "10.0.0.9",
    mac: null,
    latencyMs: 0,
    idle: "off",
    x: null,
    y: null,
    rotation: 0
  } as never);
  return { led, timeline, device };
}

const fxName = (timeline: InMemoryTimelineRepository, id: string, songId: string) =>
  timeline.listRegions(songId).find((r) => r.id === id)?.effect.fxName;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("LedService.syncEffectNames (a new firmware's effect list)", () => {
  it("returns from the catalog call before every song has been read, and finishes on later turns", async () => {
    const { led, timeline, device } = service();
    timeline.upsertRegion(region("a", "song-a", 2));
    timeline.upsertRegion(region("b", "song-b", 1));

    await led.getCatalog(device.id);

    // the call did not walk the whole library in one go: the next song waits for a turn
    expect(fxName(timeline, "a", "song-a")).toBe("Fest Strobe");
    expect(fxName(timeline, "b", "song-b")).toBeUndefined();

    await vi.advanceTimersByTimeAsync(0);
    expect(fxName(timeline, "b", "song-b")).toBe("Blink");
  });

  it("keeps an edit made to a later song while the sync runs, and names it", async () => {
    const { led, timeline, device } = service();
    timeline.upsertRegion(region("a", "song-a", 2));
    timeline.upsertRegion(region("b", "song-b", 1));

    await led.getCatalog(device.id);
    // the DJ renames song b's region while songs a..? are still being walked
    led.upsertRegion({ ...region("b", "song-b", 2), label: "renamed" });
    await vi.advanceTimersByTimeAsync(0);

    const b = timeline.listRegions("song-b").find((r) => r.id === "b");
    expect(b?.label).toBe("renamed"); // the walk re-read the song, so the edit survived
    expect(b?.effect.fxName).toBe("Fest Strobe");
    expect(fxName(timeline, "a", "song-a")).toBe("Fest Strobe");
  });

  it("the same list arriving again mid-walk does not start a second walk", async () => {
    const { led, timeline, device } = service();
    timeline.upsertRegion(region("a", "song-a", 2));
    timeline.upsertRegion(region("b", "song-b", 1));

    await led.getCatalog(device.id);
    await led.getCatalog(device.id); // the editor asks again while the walk runs
    await vi.advanceTimersByTimeAsync(0);

    expect(fxName(timeline, "a", "song-a")).toBe("Fest Strobe");
    expect(fxName(timeline, "b", "song-b")).toBe("Blink");
  });

  it("stops when LEDroom quits, and a failed read neither crashes nor ends it for good", async () => {
    const { led, timeline, device } = service();
    timeline.upsertRegion(region("a", "song-a", 2));
    timeline.upsertRegion(region("b", "song-b", 1));
    const read = vi.spyOn(timeline, "listRegions").mockImplementationOnce(() => {
      throw new Error("database is locked");
    });
    await led.getCatalog(device.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(fxName(timeline, "b", "song-b")).toBeUndefined();

    await led.getCatalog(device.id); // asked again: this time it gets to song a
    led.onModuleDestroy();
    read.mockClear();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).not.toHaveBeenCalled();
    expect(fxName(timeline, "a", "song-a")).toBe("Fest Strobe");
    expect(fxName(timeline, "b", "song-b")).toBeUndefined();
  });

  it("a newer list arriving mid-walk wins, and the regions follow it", async () => {
    const { led, timeline, device } = service();
    timeline.upsertRegion(region("a", "song-a", 2));
    timeline.upsertRegion(region("b", "song-b", 1));

    await led.getCatalog(device.id);
    // firmware updates again before the walk reached song b: the new list takes over
    (NAMES as string[]).splice(1, 0, "Fade");
    try {
      await led.getCatalog(device.id);
      await vi.advanceTimersByTimeAsync(0);
      expect(fxName(timeline, "a", "song-a")).toBe("Fest Strobe"); // now number 3
      expect(fxName(timeline, "b", "song-b")).toBe("Fade"); // named by the newer list
    } finally {
      NAMES.splice(1, 1);
    }
  });
});
