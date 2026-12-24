import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import type { Region } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import type { WledClient } from "@backend/nest/features/led/wled.client";
import type { WledDiscovery } from "@backend/nest/features/led/wled.discovery";
import type { StreamSegment } from "@backend/nest/features/led/wled.stream";
import { clashes } from "@render/utils/region-clash";
import { screenOver } from "@render/utils/stage-frames";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { afterEach, describe, expect, it, vi } from "vitest";

const region = (id: string, startMs: number, endMs: number, layer?: number, fx = 1): Region => ({
  id,
  songId: "s",
  label: id,
  startMs,
  endMs,
  layer,
  effect: { ...DEFAULT_WLED_EFFECT, fx }
});

describe("region layers: overlap rules", () => {
  const base = { a: region("a", 0, 4000) };
  it("lets regions on different layers overlap, not on the same one", () => {
    expect(clashes(base, region("x", 1000, 3000))).toBe(true);
    expect(clashes(base, region("x", 1000, 3000, 1))).toBe(false);
    expect(clashes({ ...base, b: region("b", 0, 2000, 1) }, region("x", 1000, 3000, 1))).toBe(true);
  });
});

describe("region layers: Stage preview blend", () => {
  it("screens a layer over the base like WLED blend mode 10", () => {
    const rgb = new Uint8Array([0, 128, 255, 10]);
    screenOver(rgb, new Uint8Array([128, 128, 0]), 0);
    expect([...rgb]).toEqual([128, 191, 255, 10]);
  });
});

describe("region layers on the strip (scheduler)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("plays an upper layer on an overlay segment over the base, set up once", async () => {
    const timeline = new InMemoryTimelineRepository();
    const device = timeline.upsertDevice({
      name: "strip",
      host: "10.0.0.9",
      mac: null,
      latencyMs: 0,
      idle: "off",
      x: null,
      y: null,
      rotation: 0
    });
    timeline.upsertRegion({ ...region("base", 0, 8000, undefined, 3) });
    timeline.upsertRegion({ ...region("top", 2000, 6000, 1, 7) });

    const packets: StreamSegment[][] = [];
    const created: { id: number; name: string; blendMode: number }[][] = [];
    const wled = {
      connect: () => {},
      canStream: () => true,
      canStreamAhead: () => false,
      streamSegments: (_host: string, segments: StreamSegment[]) => packets.push(segments),
      getCatalog: async () => ({
        segments: [
          { id: 0, start: 0, stop: 144, name: "" },
          { id: 1, start: 144, stop: 288, name: "" }
        ],
        maxSegments: 32
      }),
      setLayerSegments: (_d: unknown, segs: { id: number; name: string; blendMode: number }[]) =>
        created.push(segs),
      segmentOff: () => {},
      ownSegmentIds: () => [0, 1],
      measuredDelayMs: () => 0,
      onLive: () => () => {},
      onCatalogChanged: () => () => {},
      onSegments: () => () => {},
      onOwnSegmentsChanged: () => () => {},
      setLive: () => {},
      setMuted: () => {},
      isMuted: () => false,
      cachedCatalog: () => undefined,
      savedLedCount: () => null,
      takesWindows: () => false
    } as unknown as WledClient;
    const discovery = { onFound: () => () => {} } as unknown as WledDiscovery;
    const overlays = new LayerSegments(wled);

    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const led = new LedService(new TransportService(), timeline, wled, discovery, overlays);
    led.loadSong("s", {
      startOffsetMs: 0,
      bpm: 120,
      totalBeats: 20,
      beats: Array.from({ length: 20 }, (_, i) => ({
        beatWithinBar: (i % 4) + 1,
        bpm: 120,
        offsetMs: i * 500
      })),
      encoderDelayMs: 0
    });
    const tick = (led as unknown as { tick: () => void }).tick.bind(led);
    const advance = (ms: number) => {
      for (let t = 0; t < ms; t += 25) {
        now += 25;
        vi.spyOn(Date, "now").mockReturnValue(now);
        tick();
      }
    };
    led.play(0);
    advance(3000); // into the overlap: the overlay segments get set up
    await overlays.idle(device.host);
    advance(500);

    // the layer's segments: one per strip segment, appended after them, blended (screen)
    expect(created).toHaveLength(1);
    expect(created[0].map((s) => [s.id, s.name, s.blendMode])).toEqual([
      [2, "LEDroom layer 2", 10],
      [3, "LEDroom layer 2", 10]
    ]);
    // both play at once: the base on segment 0, the layer on its overlay segment 2
    const last = packets.at(-1)!;
    expect(last.find((s) => s.segId === 0)?.effect?.fx).toBe(3);
    expect(last.find((s) => s.segId === 2)?.effect?.fx).toBe(7);

    // after the layer region: its overlay segment goes off, the base plays on
    advance(3000);
    const after = packets.at(-1)!;
    expect(after.find((s) => s.segId === 2)?.effect).toBeUndefined();
    expect(after.find((s) => s.segId === 0)?.effect?.fx).toBe(3);
    led.stop();
  });
});

describe("region layers held still (paused preview)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("holds every layer on air at the paused moment, as the stage view draws it", async () => {
    const timeline = new InMemoryTimelineRepository();
    const device = timeline.upsertDevice({
      name: "strip",
      host: "10.0.0.9",
      mac: null,
      latencyMs: 0,
      idle: "off",
      x: null,
      y: null,
      rotation: 0
    });
    timeline.upsertRegion({ ...region("base", 0, 8000, undefined, 3) });
    timeline.upsertRegion({ ...region("top", 2000, 6000, 1, 7) });
    timeline.upsertRegion({ ...region("later", 6000, 8000, 1, 9) });

    const applied: { seg: number; fx: number; hold?: boolean; blendMode?: number }[] = [];
    const off: number[] = [];
    const wled = {
      connect: () => {},
      canStream: () => true,
      canStreamAhead: () => false,
      streamSegments: () => {},
      applySegment: (
        _d: unknown,
        seg: number,
        effect: { fx: number },
        opts: { hold?: boolean; blendMode?: number }
      ) => applied.push({ seg, fx: effect.fx, hold: opts.hold, blendMode: opts.blendMode }),
      getCatalog: async () => ({
        segments: [{ id: 0, start: 0, stop: 144, name: "" }],
        maxSegments: 32
      }),
      setLayerSegments: () => {},
      segmentOff: (_d: unknown, seg: number) => off.push(seg),
      ownSegmentIds: () => [0],
      measuredDelayMs: () => 0,
      onLive: () => () => {},
      onCatalogChanged: () => () => {},
      onSegments: () => () => {},
      onOwnSegmentsChanged: () => () => {},
      setLive: () => {},
      setMuted: () => {},
      isMuted: () => false,
      cachedCatalog: () => undefined,
      savedLedCount: () => null,
      takesWindows: () => false
    } as unknown as WledClient;
    const discovery = { onFound: () => () => {} } as unknown as WledDiscovery;
    const overlays = new LayerSegments(wled);
    const led = new LedService(new TransportService(), timeline, wled, discovery, overlays);
    led.loadSong("s", {
      startOffsetMs: 0,
      bpm: 120,
      totalBeats: 20,
      beats: Array.from({ length: 20 }, (_, i) => ({
        beatWithinBar: (i % 4) + 1,
        bpm: 120,
        offsetMs: i * 500
      })),
      encoderDelayMs: 0
    });

    led.previewAt(3000); // sets up the layer's overlay segment (1)
    await overlays.idle(device.host);
    applied.length = 0;
    led.previewAt(3000);
    // the base on its segment, the layer on its overlay, both held, the layer screened
    expect(applied).toEqual([
      { seg: 0, fx: 3, hold: true, blendMode: undefined },
      { seg: 1, fx: 7, hold: true, blendMode: 10 }
    ]);

    // later, only the base: the layer's overlay switches off
    applied.length = 0;
    led.previewAt(1000);
    expect(applied).toEqual([{ seg: 0, fx: 3, hold: true, blendMode: undefined }]);
    expect(off).toContain(1);
  });
});
