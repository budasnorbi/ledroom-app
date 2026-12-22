import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { SWITCH_AHEAD_MS } from "@backend/nest/features/led/led.constants";
import { LedService } from "@backend/nest/features/led/led.service";
import type { Region } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import type { WledClient } from "@backend/nest/features/led/wled.client";
import type { WledDiscovery } from "@backend/nest/features/led/wled.discovery";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { beforeEach, describe, expect, it } from "vitest";

/**
 * Focus loop: the renderer seeks back at the loop's end, but devices are sent their
 * state `lead` ms ahead of the music. Near the end they must get the loop's start,
 * not the region that follows it.
 */
describe("scheduler: focus loop", () => {
  const LEAD = 40;
  const timeline = new InMemoryTimelineRepository();
  const strip = timeline.upsertDevice({
    name: "a",
    host: "10.0.0.1",
    mac: null,
    latencyMs: 0,
    idle: "off",
    x: null,
    y: null,
    rotation: 0
  });
  const wled = {
    connect: () => {},
    canStream: () => true,
    canStreamAhead: () => false,
    ownSegmentIds: () => [],
    measuredDelayMs: () => LEAD,
    onLive: () => () => {},
    onCatalogChanged: () => () => {},
    onSegments: () => () => {},
    cachedCatalog: () => undefined
  } as unknown as WledClient;
  const discovery = { onFound: () => () => {} } as unknown as WledDiscovery;
  const region = (id: string, startMs: number, endMs: number, segId = 0) =>
    timeline.upsertRegion({
      id,
      songId: "s",
      label: id,
      startMs,
      endMs,
      deviceId: strip.id,
      segId,
      effect: { ...DEFAULT_WLED_EFFECT, fx: 1 }
    });
  region("before", 0, 1000);
  region("looped", 1000, 3000);
  region("after", 3000, 5000);
  // another segment: a region inside the loop, starting after its start
  region("inner", 2000, 3000, 1);

  const led = new LedService(
    new TransportService(),
    timeline,
    wled,
    discovery,
    new LayerSegments(wled)
  );
  led.loadSong("s", { bpm: 128, beats: [], startOffsetMs: 0, totalBeats: 0, encoderDelayMs: 0 });
  const owners = (t: number) =>
    Object.fromEntries(
      [...(led as unknown as { ownersAt(t: number): Map<string, Region> }).ownersAt(t)].map(
        ([key, r]) => [key.split(":")[1], r.id]
      )
    );

  beforeEach(() => led.setLoop(null));

  it("without a loop, sends what follows the region ahead of its start", () => {
    expect(owners(3000 - LEAD + 1)["0"]).toBe("after");
  });

  it("near the loop's end, sends the loop's start instead of what follows", () => {
    led.setLoop({ startMs: 1000, endMs: 3000 });
    expect(owners(3000 - LEAD + 1)).toEqual({ "0": "looped" });
    // past the end (the renderer's seek back not yet arrived): still the loop
    expect(owners(3005)["0"]).toBe("looped");
  });

  it("keeps a region inside the loop on air until the music leaves it", () => {
    led.setLoop({ startMs: 1000, endMs: 3000 });
    // `from` (lead + switch-ahead) already wrapped, `at` still in the inner region
    const t = 3000 - LEAD - SWITCH_AHEAD_MS / 2;
    expect(owners(t)).toEqual({ "0": "looped", "1": "inner" });
  });

  it("does not wrap while the music is before the loop", () => {
    led.setLoop({ startMs: 1000, endMs: 3000 });
    expect(owners(500)["0"]).toBe("before");
  });

  it("ignores an empty range", () => {
    led.setLoop({ startMs: 2000, endMs: 2000 });
    expect(owners(3000 - LEAD + 1)["0"]).toBe("after");
  });
});
