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

/** A streaming strip with one region at 0-1000 ms; `sent` = what reaches it, in order. */
function setUp(idle: WledDevice["idle"]) {
  const sent: string[] = [];
  let found: (strip: { host: string; mac: string }) => void = () => undefined;
  const wled = {
    connect: () => undefined,
    moved: () => undefined,
    forget: () => undefined,
    canStream: () => true,
    canStreamAhead: () => false,
    streamSegments: (_: string, segs: { segId: number; effect?: unknown }[]) =>
      segs.forEach((s) => sent.push(`stream ${s.effect ? "lit" : "off"} ${s.segId}`)),
    releaseSegment: (_: unknown, id: number) => sent.push(`release ${id}`),
    cachedCatalog: () => undefined,
    savedLedCount: () => 900,
    takesWindows: () => false,
    segmentOff: (_: unknown, id: number) => sent.push(`off ${id}`),
    segmentsOffNow: async (_: string, ids: number[]) =>
      void ids.forEach((id) => sent.push(`off ${id}`)),
    applySegment: (_: unknown, id: number) => sent.push(`lit ${id}`),
    ownSegmentIds: () => [0],
    measuredDelayMs: () => 0,
    onLive: () => undefined,
    onCatalogChanged: () => undefined,
    onSegments: () => undefined,
    onOwnSegmentsChanged: () => undefined
  };
  const led = new LedService(
    new TransportService(),
    new InMemoryTimelineRepository(),
    wled as never,
    { onFound: (l: typeof found) => void (found = l) } as never,
    new LayerSegments(wled as never)
  );
  const device = led.upsertDevice({
    name: "n",
    host: "h",
    mac: "m",
    latencyMs: 0,
    idle,
    x: null,
    y: null,
    rotation: 0
  } as never);
  led.loadSong("s", { bpm: 120, startOffsetMs: 0, beats: [] } as never);
  led.upsertRegion({
    id: "a",
    songId: "s",
    label: "a",
    startMs: 0,
    endMs: 1000,
    effect: { ...DEFAULT_WLED_EFFECT, fx: 1 }
  } as Region);
  /** Playback goes on by `ms`, the scheduler ticking. */
  const run = (ms: number) => {
    for (let i = 0; i < ms; i += 10) {
      now += 10;
      vi.advanceTimersByTime(10);
    }
  };
  return { led, device, sent, run, find: (host: string) => found({ host, mac: "m" }) };
}

// control: "keep" set before the region started
it("control: a kept effect goes off with the pause", () => {
  const { led, sent, run } = setUp("keep");
  led.play(0);
  run(1500);
  expect(sent.at(-1)).toBe("release 0");
  led.pause();
  expect(sent.at(-1)).toBe("off 0");
});

it("a kept effect stays through a long gap in the song, and the pause ends it", () => {
  const { led, sent, run } = setUp("keep");
  vi.spyOn(Date, "now").mockImplementation(() => now);
  led.play(0);
  run(1500);
  sent.length = 0;
  let quiet = 0;
  let longest = 0;
  for (let s = 0; s < 90; s++) {
    const before = sent.length;
    run(1000);
    quiet = sent.length > before ? 0 : quiet + 1;
    longest = Math.max(longest, quiet);
  }
  expect(longest).toBeLessThan(15); // the strip goes to Home Assistant after 30 s of silence
  expect(new Set(sent)).toEqual(new Set(["release 0"])); // and nothing changes its look
  led.pause();
  expect(sent.at(-1)).toBe("off 0");
  sent.length = 0;
  run(60_000);
  expect(sent).toEqual([]);
});

it("switched to 'keep last effect' while its region plays, a strip still goes off with the pause", () => {
  const { led, device, sent, run } = setUp("off");
  led.play(0);
  run(500);
  led.upsertDevice({ ...device, idle: "keep" });
  run(1000);
  expect(sent.at(-1)).toBe("release 0"); // lit, kept after its region
  led.pause();
  expect(sent.at(-1)).toBe("off 0");
});

it("switched to 'switch off' while it shows a kept effect, a strip goes off", () => {
  const { led, device, sent, run } = setUp("keep");
  led.play(0);
  run(1500);
  expect(sent.at(-1)).toBe("release 0");
  led.upsertDevice({ ...device, idle: "off" });
  run(500);
  expect(sent.at(-1)).toMatch(/off 0$/);
});

// after 30 s without a message the firmware gives the strip back to Home Assistant; any
// message then takes it over again: its light goes out for 30 s
for (const [name, act] of [
  ["a click on an empty part of the song", (led: LedService) => led.endPreview()],
  ["opening another song", (led: LedService) => led.stop()],
  ["lights set to Off", (led: LedService) => led.setEnabled(false)],
  ["quitting", (led: LedService) => led.shutdown()]
] as const)
  it(`paused for over 30 s, ${name} leaves Home Assistant's light alone`, async () => {
    const { led, sent } = setUp("off");
    led.previewAt(500);
    expect(sent).toEqual(["lit 0"]);
    sent.length = 0;
    now += 60_000;
    await act(led);
    expect(sent).toEqual([]);
  });

it("paused for over 30 s, a strip found under a new address doesn't get the old frame again", () => {
  const { led, sent, find } = setUp("off");
  led.previewAt(500);
  sent.length = 0;
  now += 60_000;
  find("h2"); // the network scan, every 5 minutes
  expect(sent).toEqual([]);
});

it("switched off for sleep or quitting, a looped or edited song still playing lights nothing", async () => {
  const { led, sent, run } = setUp("off");
  led.play(0);
  run(100);
  await led.shutdown();
  expect(sent.at(-1)).toBe("off 0");
  sent.length = 0;
  led.seek(0); // the focus loop's end
  led.upsertRegion({ ...led.listRegions("s")[0], label: "b" });
  run(500);
  expect(sent).toEqual([]);
  led.wake();
  run(50);
  expect(sent).toContain("stream lit 0");
  await led.shutdown();
  led.play(0); // by hand: the shutdown was called off, or no wake-up was told
  expect(sent.at(-1)).toBe("stream lit 0");
});

it("a pause with live preview freezes the strip in one step, without switching it off", () => {
  const { led, sent, run } = setUp("off");
  led.play(0);
  run(500);
  sent.length = 0;
  led.pause(true);
  expect(sent).toEqual(["lit 0"]);
});

it("a pause freezes a strip at the time it was sent last, ahead of the music", () => {
  const { led, device, sent, run } = setUp("off");
  led.upsertDevice({ ...device, latencyMs: 600 });
  led.play(0);
  run(500); // the strip is at 1100 ms: past the region's end
  sent.length = 0;
  led.pause(true);
  expect(sent.filter((s) => s.startsWith("lit"))).toEqual([]);
});
