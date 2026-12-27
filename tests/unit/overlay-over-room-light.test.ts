import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import type { Region, WledDevice } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import { performance } from "perf_hooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let now: number;
beforeEach(() => {
  now = 100_000;
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const run = (ms: number) => {
  for (let i = 0; i < ms; i += 10) {
    now += 10;
    vi.advanceTimersByTime(10);
  }
};

/** A strip whose own segment 0 Home Assistant lit; `sent` = what reaches it, in order. */
async function setUp(idle: WledDevice["idle"], canStream: boolean) {
  const sent: string[] = [];
  const wled = {
    connect: () => undefined,
    canStream: () => canStream,
    canStreamAhead: () => false,
    streamSegments: (_: string, segs: { segId: number; effect?: unknown }[]) =>
      segs.forEach((s) => sent.push(`${s.effect ? "lit" : "off"} ${s.segId}`)),
    releaseSegment: (_: unknown, id: number) => sent.push(`release ${id}`),
    getCatalog: async () => ({
      ver: "16.0.1",
      segments: [{ id: 0, start: 0, stop: 60, name: "" }],
      maxSegments: 32
    }),
    setLayerSegments: () => true,
    cachedCatalog: () => undefined,
    savedLedCount: () => 60,
    takesWindows: () => false,
    segmentOff: (_: unknown, id: number) => sent.push(`off ${id}`),
    applySegment: (_: unknown, id: number) => sent.push(`lit ${id}`),
    ownSegmentIds: () => [0],
    measuredDelayMs: () => 0,
    onLive: () => undefined,
    onCatalogChanged: () => undefined,
    onSegments: () => undefined,
    onOwnSegmentsChanged: () => undefined
  };
  const overlays = new LayerSegments(wled as never);
  const led = new LedService(
    new TransportService(),
    new InMemoryTimelineRepository(),
    wled as never,
    { onFound: () => undefined } as never,
    overlays
  );
  const place = { x: null, y: null, rotation: 0 };
  led.upsertDevice({ name: "n", host: "h", mac: "m", latencyMs: 0, idle, ...place } as never);
  led.loadSong("s", { bpm: 120, startOffsetMs: 0, beats: [] } as never);
  const region = (id: string, layer: number, startMs: number, endMs: number) =>
    led.upsertRegion({
      ...{ id, songId: "s", label: id, layer, startMs, endMs },
      effect: { ...DEFAULT_WLED_EFFECT, fx: 1 }
    } as Region);
  region("over", 1, 0, 1000);
  led.previewAt(100); // sets the overlay segment 1 up
  await overlays.idle("h");
  led.stop();
  sent.length = 0;
  return { led, sent, region };
}

it("a paused frame with only an overlay switches the light under it off", async () => {
  const { led, sent } = await setUp("keep", true);
  led.previewAt(100);
  expect(sent).toEqual(["off 0", "lit 1"]);
});

it("so does the preview of an overlay region alone", async () => {
  const { led, sent } = await setUp("keep", true);
  led.preview({ effect: { ...DEFAULT_WLED_EFFECT, fx: 1 }, layer: 1 });
  expect(sent).toEqual(["off 0", "lit 1"]);
});

it.each([true, false])("so does playback (streaming: %s)", async (canStream) => {
  const { led, sent } = await setUp("keep", canStream);
  led.play(0);
  run(500);
  expect(new Set(sent)).toEqual(new Set(["off 0", "lit 1"]));
});

it("a kept effect stays under an overlay", async () => {
  const { led, sent, region } = await setUp("keep", true);
  region("base", 0, 0, 300);
  led.play(0);
  run(600);
  expect(sent).toContain("lit 0");
  expect(sent).not.toContain("off 0");
});
