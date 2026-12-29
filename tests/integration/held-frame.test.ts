import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { isAppSegment } from "@backend/nest/features/led/led.constants";
import { LedService } from "@backend/nest/features/led/led.service";
import type { Region } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import { performance } from "perf_hooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** Paused with live preview on: the frame the strip holds, while its segments change in WLED. */
type Seg = { id: number; start: number; stop: number; name: string };
const region = (id: string, layer?: number): Region =>
  ({
    id,
    songId: "s",
    label: id,
    startMs: 0,
    endMs: 1000,
    layer,
    effect: { ...DEFAULT_WLED_EFFECT, fx: 1 }
  }) as Region;

let now: number;
beforeEach(() => {
  now = 100_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => vi.restoreAllMocks());

function setUp() {
  const sent: string[] = [];
  const strip = { segs: [{ id: 0, start: 0, stop: 900, name: "" }] as Seg[], answers: true };
  const onSegments: ((host: string, segs: Seg[], back?: boolean) => void)[] = [];
  const onOwn: ((host: string) => void)[] = [];
  const wled = {
    connect: () => undefined,
    forget: () => undefined,
    canStream: () => false,
    canStreamAhead: () => false,
    cachedCatalog: () => undefined,
    savedLedCount: () => 900,
    takesWindows: () => false,
    segmentOff: (_: unknown, id: number) => sent.push(`off ${id}`),
    segmentsOffNow: async () => undefined,
    applySegment: (_: unknown, id: number) => sent.push(`lit ${id}`),
    ownSegmentIds: () => strip.segs.filter((s) => !isAppSegment(s.name)).map((s) => s.id),
    measuredDelayMs: () => 0,
    onLive: () => undefined,
    onCatalogChanged: () => undefined,
    onSegments: (l: (typeof onSegments)[0]) => onSegments.push(l),
    onOwnSegmentsChanged: (l: (typeof onOwn)[0]) => onOwn.push(l),
    getCatalog: async () => {
      if (!strip.answers) throw new Error("no answer");
      return { segments: strip.segs, maxSegments: 32 };
    },
    setLayerSegments: (_: unknown, layers: Seg[]) => {
      const ids = new Set(layers.map((l) => l.id));
      strip.segs = [...strip.segs.filter((s) => !ids.has(s.id)), ...layers];
      return true;
    }
  };
  const overlays = new LayerSegments(wled as never);
  const led = new LedService(
    new TransportService(),
    new InMemoryTimelineRepository(),
    wled as never,
    { onFound: () => undefined } as never,
    overlays
  );
  const device = led.upsertDevice({
    name: "n",
    host: "h",
    mac: null,
    latencyMs: 0,
    idle: "off",
    x: null,
    y: null,
    rotation: 0
  } as never);
  led.loadSong("s", { bpm: 120, startOffsetMs: 0, beats: [] } as never);
  /** The strip's own segments cut anew in WLED. */
  const cut = (...stops: number[]) => {
    const own = stops.map((stop, id) => ({ id, start: stops[id - 1] ?? 0, stop, name: "" }));
    strip.segs = [...own, ...strip.segs.filter((s) => isAppSegment(s.name))];
    onOwn.forEach((l) => l("h"));
    onSegments.forEach((l) => l("h", strip.segs));
  };
  /** The strip connected anew. */
  const back = () => onSegments.forEach((l) => l("h", strip.segs, true));
  return { led, overlays, device, sent, strip, cut, back };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

it("puts the held frame on new segments only while the strip is still the app's", () => {
  const { led, sent, cut } = setUp();
  led.upsertRegion(region("a"));
  cut(900); // the strip's first report
  led.previewAt(500);
  sent.length = 0;
  now += 5000;
  cut(450, 900);
  expect(sent).toEqual(["lit 0", "lit 1"]);
  // Home Assistant's again: a scene with other segments is not replaced by the old frame
  sent.length = 0;
  now += 31_000;
  cut(900);
  expect(sent).toEqual([]);
});

it("a strip that keeps reconnecting gets the held frame again, but not for ever", () => {
  const { led, sent, back } = setUp();
  led.upsertRegion(region("a"));
  back(); // the strip's first report
  led.previewAt(500);
  sent.length = 0;
  now += 20_000;
  back();
  expect(sent).toEqual(["lit 0"]);
  // each frame goes to every strip: Home Assistant would get none of them back
  sent.length = 0;
  for (let i = 0; i < 10; i++) {
    now += 20_000;
    back();
  }
  expect(sent).toEqual([]);
});

it("moves the overlay segments with the strip's own instead of adding new ones", async () => {
  const { led, strip, cut } = setUp();
  led.upsertRegion(region("a"));
  led.upsertRegion(region("b", 1));
  led.upsertRegion(region("c", 2));
  led.previewAt(500);
  await settle();
  expect(strip.segs).toHaveLength(3);
  for (let i = 1; i <= 5; i++) {
    cut(900 - i);
    led.previewAt(500);
    await settle();
  }
  expect(strip.segs.map((s) => s.stop)).toEqual([895, 895, 895]);
});

it("doesn't light a deleted region that waited for its overlay segments", async () => {
  const { led, overlays, device, sent, strip } = setUp();
  strip.answers = false;
  led.upsertRegion(region("a", 1));
  led.preview(region("a", 1));
  led.saveRegions([], ["a"]);
  await settle();
  strip.answers = true;
  overlays.clear();
  for (const name of ["x", "y"]) {
    led.upsertDevice({ ...device, name });
    await settle();
  }
  expect(sent.filter((s) => s.startsWith("lit"))).toEqual([]);
});

it("shows an edit made while paused, once for all regions of the edit", async () => {
  const { led, sent, cut } = setUp();
  led.upsertRegion(region("a"));
  cut(900);
  led.previewAt(500);
  sent.length = 0;
  led.upsertRegion({ ...region("a"), effect: { ...region("a").effect, fx: 2 } });
  led.upsertRegion({ ...region("b"), startMs: 1000, endMs: 2000 });
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(sent).toEqual(["lit 0"]);
});

it("sets the layers up as soon as a strip that didn't answer reports", async () => {
  const { overlays, device, strip, cut } = setUp();
  strip.answers = false;
  overlays.ensure(device, "x");
  await settle();
  strip.answers = true;
  overlays.ensure(device, "x"); // just failed: not asked again and again
  await settle();
  expect(strip.segs).toHaveLength(1);
  cut(900);
  overlays.ensure(device, "x");
  await settle();
  expect(strip.segs).toHaveLength(2);
});
