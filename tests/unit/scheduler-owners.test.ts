import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { SWITCH_AHEAD_MS } from "@backend/nest/features/led/led.constants";
import { LedService } from "@backend/nest/features/led/led.service";
import type { Region, WledDevice } from "@backend/nest/features/led/led.types";
import { playsOn } from "@backend/nest/features/led/region-targets";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import type { WledClient } from "@backend/nest/features/led/wled.client";
import type { WledDiscovery } from "@backend/nest/features/led/wled.discovery";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { describe, expect, it } from "vitest";

/** Deterministic random numbers (the same regions on every run). */
function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

/**
 * The scheduler's owner lookup stops scanning at the first region that starts too
 * late (regions sorted by start). It must pick exactly the owners a full scan picks.
 */
describe("scheduler: region owners", () => {
  const timeline = new InMemoryTimelineRepository();
  const device = (name: string, host: string, latencyMs: number) =>
    timeline.upsertDevice({
      name,
      host,
      mac: null,
      latencyMs,
      idle: "off",
      x: null,
      y: null,
      rotation: 0
    });
  // one strip streams (regions are sent SWITCH_AHEAD_MS early), with a measured delay;
  // the other takes JSON and has a large manual offset
  const streaming = device("a", "10.0.0.1", 0);
  const json = device("b", "10.0.0.2", 120);
  const wled = {
    connect: () => {},
    canStream: (host: string) => host === streaming.host,
    canStreamAhead: () => false,
    ownSegmentIds: () => [],
    measuredDelayMs: (host: string) => (host === streaming.host ? 17 : null),
    onLive: () => () => {},
    onCatalogChanged: () => () => {},
    onSegments: () => () => {},
    cachedCatalog: () => undefined
  } as unknown as WledClient;
  const discovery = { onFound: () => () => {} } as unknown as WledDiscovery;

  const random = seeded(7);
  for (let i = 0; i < 300; i++) {
    const startMs = Math.round(random() * 120_000);
    timeline.upsertRegion({
      id: `r${i}`,
      songId: "s",
      label: `r${i}`,
      startMs,
      endMs: startMs + 50 + Math.round(random() * 8000),
      deviceId: random() < 0.5 ? streaming.id : json.id,
      allStrips: random() < 0.3 || undefined,
      segId: Math.floor(random() * 3),
      effect: { ...DEFAULT_WLED_EFFECT, fx: 1 + i }
    });
  }
  const led = new LedService(
    new TransportService(),
    timeline,
    wled,
    discovery,
    new LayerSegments(wled)
  );
  led.loadSong("s", { bpm: 128, beats: [], startOffsetMs: 0, totalBeats: 0, encoderDelayMs: 0 });

  /** The lookup as it was: every region, every device; the region starting last wins. */
  function fullScan(t: number): Map<string, string> {
    const devices: WledDevice[] = [streaming, json];
    const regions = [...timeline.listRegions("s")].sort((a, b) => a.startMs - b.startMs);
    const owners = new Map<string, string>();
    for (const region of regions as Region[]) {
      for (const d of devices.filter((x) => playsOn(region, x.id))) {
        const at = t + (wled.measuredDelayMs(d.host) ?? 0) + d.latencyMs;
        const ahead = wled.canStream(d.host) ? SWITCH_AHEAD_MS : 0;
        if (at + ahead < region.startMs || at >= region.endMs) continue;
        owners.set(`${d.id}:${region.segId}`, region.id);
      }
    }
    return owners;
  }

  it("picks the same owner for every segment as a full scan, at any time", () => {
    const ownersAt = (t: number) =>
      (led as unknown as { ownersAt(t: number): Map<string, Region> }).ownersAt(t);
    const times = [-1000, 0, ...Array.from({ length: 400 }, () => random() * 130_000), 200_000];
    for (const t of times) {
      const fast = new Map([...ownersAt(t)].map(([key, r]) => [key, r.id]));
      expect(fast, `t = ${t}`).toEqual(fullScan(t));
    }
  });

  it("keeps the regions in start order after an edit moves one", () => {
    led.upsertRegion({ ...timeline.getRegion("r0")!, startMs: 500, endMs: 900 } as Region);
    const starts = (led as unknown as { regions: Region[] }).regions.map((r) => r.startMs);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });
});

describe("scheduler: a region on all segments", () => {
  it("owns every own segment of its strip; a later region takes its segment over", () => {
    const timeline = new InMemoryTimelineRepository();
    const room = timeline.upsertDevice({
      name: "room",
      host: "10.0.0.3",
      mac: null,
      latencyMs: 0,
      idle: "off",
      x: null,
      y: null,
      rotation: 0
    });
    const wled = {
      connect: () => {},
      canStream: () => false,
      canStreamAhead: () => false,
      ownSegmentIds: () => [0, 1, 2, 3],
      measuredDelayMs: () => null,
      onLive: () => () => {},
      onCatalogChanged: () => () => {},
      onSegments: () => () => {},
      cachedCatalog: () => undefined
    } as unknown as WledClient;
    const region = (id: string, startMs: number, more: Partial<Region>) =>
      timeline.upsertRegion({
        id,
        songId: "s",
        label: id,
        startMs,
        endMs: 10_000,
        deviceId: room.id,
        segId: 0,
        effect: DEFAULT_WLED_EFFECT,
        ...more
      });
    region("whole", 0, { allSegments: true });
    region("wall", 1000, { segId: 2, layer: 1 });
    region("wall-base", 2000, { segId: 2 });
    const led = new LedService(
      new TransportService(),
      timeline,
      wled,
      { onFound: () => () => {} } as unknown as WledDiscovery,
      new LayerSegments(wled)
    );
    led.loadSong("s", { bpm: 128, beats: [], startOffsetMs: 0, totalBeats: 0, encoderDelayMs: 0 });
    const ownersAt = (t: number) =>
      Object.fromEntries(
        [...(led as unknown as { ownersAt(t: number): Map<string, Region> }).ownersAt(t)].map(
          ([key, r]) => [key, r.id]
        )
      );
    const seg = (id: number) => `${room.id}:${id}`;
    expect(ownersAt(500)).toEqual({
      [seg(0)]: "whole",
      [seg(1)]: "whole",
      [seg(2)]: "whole",
      [seg(3)]: "whole"
    });
    // the layer region waits for its overlay segments (not set up in this test)
    expect(ownersAt(2500)).toEqual({
      [seg(0)]: "whole",
      [seg(1)]: "whole",
      [seg(2)]: "wall-base",
      [seg(3)]: "whole"
    });
  });
});
