import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { STREAM_LOOKAHEAD_MS } from "@backend/nest/features/led/led.constants";
import { LedService } from "@backend/nest/features/led/led.service";
import type { WledDevice } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import type { WledClient } from "@backend/nest/features/led/wled.client";
import type { WledDiscovery } from "@backend/nest/features/led/wled.discovery";
import { encodeStatePacket, StreamSegment } from "@backend/nest/features/led/wled.stream";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { describe, expect, it } from "vitest";

/** Lookahead: each streamed segment carries its next state, so the device switches on its own. */
describe("stream lookahead", () => {
  const LEAD = 40;
  const timeline = new InMemoryTimelineRepository();
  timeline.upsertDevice({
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
    canStreamAhead: () => true,
    ownSegmentIds: () => [],
    measuredDelayMs: () => LEAD,
    onLive: () => () => {},
    onCatalogChanged: () => () => {},
    onSegments: () => () => {},
    onOwnSegmentsChanged: () => () => {},
    cachedCatalog: () => undefined,
    savedLedCount: () => null
  } as unknown as WledClient;
  const discovery = { onFound: () => () => {} } as unknown as WledDiscovery;
  const region = (id: string, startMs: number, endMs: number, fx: number) =>
    timeline.upsertRegion({
      id,
      songId: "s",
      label: id,
      startMs,
      endMs,
      effect: { ...DEFAULT_WLED_EFFECT, fx }
    });
  region("a", 0, 1000, 1);
  region("b", 1000, 3000, 2); // ends into nothing: off (idle "off")
  region("d", 5000, 6000, 4); // far ahead

  const transport = new TransportService();
  const led = new LedService(transport, timeline, wled, discovery, new LayerSegments(wled));
  led.loadSong("s", { bpm: 128, beats: [], startOffsetMs: 0, totalBeats: 0, encoderDelayMs: 0 });
  const upcoming = (t: number) => {
    transport.seek(t);
    const device = timeline.listDevices()[0] as WledDevice;
    return (
      led as unknown as { upcoming(d: WledDevice): Map<number, StreamSegment["next"]> }
    ).upcoming(device);
  };

  it("sends the next region and when it is due after the current state", () => {
    const next = upcoming(1000 - LEAD - 100); // the device is sent song time 900
    expect(next.get(0)?.inMs).toBe(100);
    expect(next.get(0)?.state.effect?.fx).toBe(2);
    expect(next.get(0)?.state.hold).toBeUndefined();
  });

  it("sends off for a region ending into nothing on an idle-off strip", () => {
    const next = upcoming(3000 - LEAD - 50);
    expect(next.get(0)).toEqual({ inMs: 50, state: { segId: 0 } });
  });

  it("looks only STREAM_LOOKAHEAD_MS ahead", () => {
    expect(upcoming(5000 - LEAD - STREAM_LOOKAHEAD_MS - 1).has(0)).toBe(false);
    expect(upcoming(5000 - LEAD - STREAM_LOOKAHEAD_MS + 1).has(0)).toBe(true);
  });

  it("holds the loop's first look while it is sent ahead of the loop's end", () => {
    const early = (at: number) =>
      (led as unknown as { isEarly(r: unknown, at: number): boolean }).isEarly(
        timeline.listRegions("s").find((r) => r.id === "a"),
        at
      );
    expect(early(2990)).toBe(false);
    led.setLoop({ startMs: 0, endMs: 3000 });
    expect(early(2990)).toBe(true);
    expect(early(2000)).toBe(false); // long over, the loop's end is far
    expect(early(500)).toBe(false); // playing
    led.setLoop(null);
  });

  it("encodes the lookahead block after the audio block", () => {
    const effect = { ...DEFAULT_WLED_EFFECT, fx: 9 };
    const b = encodeStatePacket(
      1,
      false,
      [
        {
          segId: 3,
          effect,
          next: { inMs: 120.4, state: { segId: 3, effect: { ...effect, fx: 7 } } }
        }
      ],
      3,
      2 ** 32 + 42
    );
    const at = 10 + 32 + 3;
    expect(b.length).toBe(at + 5 + 34);
    expect(b.readUInt32LE(at)).toBe(42);
    expect(b[at + 4]).toBe(1);
    expect(b.readUInt16LE(at + 5)).toBe(120);
    expect(b[at + 7]).toBe(3); // segment id
    expect(b[at + 7 + 2]).toBe(7); // fx
  });

  it("leaves the block out without a sender time (firmware without lookahead)", () => {
    const b = encodeStatePacket(1, false, [{ segId: 0, effect: DEFAULT_WLED_EFFECT }], 3);
    expect(b.length).toBe(10 + 32 + 3);
  });
});
