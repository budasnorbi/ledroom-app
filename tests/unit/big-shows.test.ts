import { DeckMixService } from "@backend/nest/features/led/deck-mix.service";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import type { RegionInput } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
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

it("builds one strip's show per tick, so the others' lights go on meanwhile", async () => {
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
  repo.replaceRegions("s", [region({})]);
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
    { getSongDetails: async () => ({ beatGrid: grid, encoderDelayMs: 0 }) } as never
  ) as unknown as { tick(): void; sentAt: Map<string, number> };
  const perTick: number[] = [];
  for (let i = 0; i < 12; i++) {
    const before = uploads.length;
    mix.sentAt.clear();
    mix.tick();
    await new Promise((r) => setTimeout(r, 1));
    perTick.push(uploads.length - before);
  }
  expect(Math.max(...perTick)).toBe(1);
  expect(uploads.toSorted()).toEqual(hosts); // each its turn, none twice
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
