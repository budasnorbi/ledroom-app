import { DeckMixService } from "@backend/nest/features/led/deck-mix.service";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import type { RegionInput } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import * as stream from "@backend/nest/features/led/wled.stream";
import { performance } from "perf_hooks";
import { expect, it, vi } from "vitest";

const catalog = {
  ...{ ledCount: 100, maxSegments: 32, effects: ["Solid", "Fest Bump"], fxdata: ["", ""] },
  segments: [{ id: 0, start: 0, stop: 100 }]
};
const uploads: string[] = [];
const wled = new Proxy(
  {
    cachedCatalog: () => catalog,
    ownSegmentIds: () => [0],
    canStream: () => true,
    takesWindows: () => true,
    takesGlides: () => true,
    showCapacity: () => 96 * 1024,
    measuredDelayMs: () => 0,
    status: () => ({ connected: true }),
    uploadShow: async (host: string) => !!uploads.push(host)
  } as Record<string, unknown>,
  { get: (t, k: string) => t[k] ?? (() => undefined) }
) as never;
const beats = Array.from({ length: 64 }, (_, i) => ({
  ...{ offsetMs: i * 500, bpm: 120, beatWithinBar: (i % 4) + 1 }
}));
const grid = { bpm: 120, startOffsetMs: 0, encoderDelayMs: 0, beats };
const region = (over: object) =>
  ({
    ...{ id: "r", songId: "s", label: "Look", startMs: 0, endMs: 8000 },
    effect: { ...DEFAULT_WLED_EFFECT, fx: 1, fxName: "Fest Bump", clock: true, period: 1 },
    ...over
  }) as RegionInput;

function setUp() {
  const repo = new InMemoryTimelineRepository();
  const led = new LedService(
    new TransportService(),
    repo,
    wled,
    { onFound: () => undefined } as never,
    new LayerSegments(wled)
  );
  return { repo, led };
}

/** DJ mode with song "s" playing on deck 1, on four strips. */
function decksOn(regions: RegionInput[], details: () => Promise<unknown>) {
  const { repo, led } = setUp();
  const hosts = ["a", "b", "c", "d"];
  for (const host of hosts)
    led.upsertDevice({
      name: host,
      host,
      mac: host,
      latencyMs: 0,
      idle: "off",
      x: 0,
      y: 0,
      rotation: 0
    } as never);
  repo.replaceRegions("s", regions);
  const deck = { ...{ fader: 1, timeMs: 1000, bpm: 120, playing: true, songId: "s", rate: 1 } };
  const mix = new DeckMixService(
    {
      getDecks: () => [{ ...deck, low: 0.5, mid: 0.5, high: 0.5, cfx: 0, readAt: performance.now() }, null], // prettier-ignore
      deckTimeMs: () => 1000
    } as never,
    repo,
    wled,
    led,
    {
      ensure: () => undefined,
      baseOf: (_host: string, id: number) => id,
      get: (_h: string, _n: string, s: number) => s + 1
    } as never,
    { getSongDetails: details } as never
  ) as unknown as { tick(): void; sentAt: Map<string, number>; regions: Map<string, unknown> };
  const tick = async () => {
    mix.sentAt.clear();
    mix.tick();
    await new Promise((r) => setTimeout(r, 1));
  };
  uploads.length = 0;
  return { mix, tick, hosts, deck };
}
const details = async () => ({ beatGrid: grid, encoderDelayMs: 0 });

it("spends a few ms per tick on building shows, so the strips' lights go on meanwhile", async () => {
  // a clock only the work on a show moves: 1 ms per state worked out
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const encode = stream.encodeSegmentBlock;
  vi.spyOn(stream, "encodeSegmentBlock").mockImplementation((...a) => (now++, encode(...a)));
  const show = Array.from({ length: 40 }, (_, i) =>
    region({ id: `r${i}`, startMs: i * 1000, endMs: (i + 1) * 1000 })
  );
  const { tick, hosts } = decksOn(show, details);
  const spent: number[] = [];
  for (let i = 0; i < 60; i++) {
    const from = now;
    await tick();
    spent.push(now - from);
  }
  expect(Math.max(...spent)).toBeLessThanOrEqual(6);
  expect(uploads.toSorted()).toEqual(hosts); // each its turn, none twice
});

it("builds a loaded song's show once, with its linked regions fitted to the beat grid", async () => {
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  let read = () => {};
  const { mix, tick, hosts, deck } = decksOn(
    [
      region({ id: "a", endMs: 4000, effect: { ...DEFAULT_WLED_EFFECT, fx: 1, fxName: "Fest Bump", clock: true, period: 4, phase: 0 } }), // prettier-ignore
      { id: "copy", songId: "s", startMs: 4500, endMs: 8000, parentId: "a" }
    ],
    () => new Promise((resolve) => (read = () => resolve(details())))
  );
  await tick(); // plays live, its grid is still being read
  read();
  for (let i = 0; i < 12; i++) {
    await tick();
    now += 500; // the regions are read again every 2 s
  }
  expect(uploads.toSorted()).toEqual(hosts);
  // the next song: the big list of this one is not kept all evening
  deck.songId = "t";
  await tick();
  expect([...mix.regions.keys()]).toEqual(["t"]);
});

it("saves a region of the open song without reading the song again, copies follow", () => {
  const { repo, led } = setUp();
  repo.replaceRegions("s", [
    region({ id: "parent" }),
    { id: "copy", songId: "s", startMs: 8000, endMs: 16_000, parentId: "parent" }
  ]);
  led.loadSong("s", grid as never);
  const read = vi.spyOn(repo, "listRegions");
  const saved = led.upsertRegion(region({ id: "parent", label: "New", startMs: 500 }));
  led.upsertRegion(region({ id: "added", startMs: 16_000, endMs: 20_000 }));
  expect(read).not.toHaveBeenCalled();
  expect(saved.label).toBe("New");
  const playing = (led as unknown as { regions: { id: string; label: string }[] }).regions;
  expect(playing.map((r) => [r.id, r.label])).toEqual([
    ["parent", "New"],
    ["copy", "New"],
    ["added", "Look"]
  ]);
  const inMemory = structuredClone(playing);
  led.refreshRegions(); // the same as reading them from the database
  expect((led as unknown as { regions: unknown[] }).regions).toEqual(inMemory);
});

it("plays a copy saved just before its original was one (a linked copy edited, then duplicated)", () => {
  const { repo, led } = setUp();
  repo.replaceRegions("s", [
    region({ id: "parent" }),
    { id: "copy", songId: "s", startMs: 8000, endMs: 16_000, parentId: "parent" }
  ]);
  led.loadSong("s", grid as never);
  // the edit that unlinks "copy" is saved a moment after the duplicate made of it
  led.saveRegions([{ id: "dup", songId: "s", startMs: 16_000, endMs: 24_000, parentId: "copy" }]);
  led.saveRegions([region({ id: "copy", startMs: 8000, endMs: 16_000 })]);
  const playing = () => (led as unknown as { regions: { id: string }[] }).regions.map((r) => r.id);
  expect(playing()).toEqual(["parent", "copy", "dup"]);
});

it("deletes regions of the open song without reading the song again", () => {
  const { repo, led } = setUp();
  repo.replaceRegions("s", [
    region({ id: "plain", startMs: 0, endMs: 4000 }),
    region({ id: "other", startMs: 4000, endMs: 8000 }),
    { id: "otherCopy", songId: "s", startMs: 8000, endMs: 12_000, parentId: "other" },
    region({ id: "parent", startMs: 12_000, endMs: 20_000 }),
    { id: "copyShort", songId: "s", startMs: 20_000, endMs: 26_000, parentId: "parent" },
    { id: "copyLong", songId: "s", startMs: 26_000, endMs: 36_000, parentId: "parent" }
  ]);
  led.loadSong("s", grid as never);
  const read = vi.spyOn(repo, "listRegions");
  led.deleteRegion("plain"); // a plain region
  led.deleteRegion("otherCopy"); // a linked copy
  led.deleteRegion("parent"); // an original whose longest copy takes over
  expect(read).not.toHaveBeenCalled();
  const playing = (led as unknown as { regions: { id: string; parentId?: string }[] }).regions;
  expect(playing.map((r) => r.id)).toEqual(["other", "copyShort", "copyLong"]);
  expect(playing.find((r) => r.id === "copyLong")?.parentId).toBeUndefined();
  expect(playing.find((r) => r.id === "copyShort")?.parentId).toBe("copyLong");
  const inMemory = structuredClone(playing);
  led.refreshRegions(); // the same as reading them from the database
  expect((led as unknown as { regions: unknown[] }).regions).toEqual(inMemory);
});

it("deletes a region of a song that is not loaded, its copies promoted in the database", () => {
  const { repo, led } = setUp();
  repo.replaceRegions("s", [
    region({ id: "parent" }),
    { id: "copyShort", songId: "s", startMs: 8000, endMs: 14_000, parentId: "parent" },
    { id: "copyLong", songId: "s", startMs: 16_000, endMs: 26_000, parentId: "parent" }
  ]);
  led.loadSong("t", grid as never); // another song is open
  led.deleteRegion("parent");
  expect(repo.listRegions("s").map((r) => [r.id, r.parentId])).toEqual([
    ["copyShort", "copyLong"],
    ["copyLong", undefined]
  ]);
});
