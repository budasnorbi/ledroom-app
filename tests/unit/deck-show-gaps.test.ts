import { DeckMixService } from "@backend/nest/features/led/deck-mix.service";
import type { DeckState } from "@backend/nest/features/led/deck-reader.service";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import type { Region } from "@backend/nest/features/led/led.types";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { performance } from "perf_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("DJ mode: shows over gaps", () => {
  const device = { id: "dev", host: "10.0.0.5", name: "strip", latencyMs: 0 };
  const region = (id: string, startMs: number, endMs: number) =>
    ({
      id,
      songId: "5",
      label: "",
      startMs,
      endMs,
      effect: { ...DEFAULT_WLED_EFFECT, fx: 7 }
    }) as Region;
  let now = 0;
  let decks: (DeckState | null)[];
  let connected: boolean;
  let capacity: number;
  let regions: Region[];
  let uploads: number;
  /** When anything went to the strip (ms). */
  let packets: number[];
  let mix: DeckMixService;

  const deck = (timeMs: number): DeckState => ({
    fader: 1,
    timeMs,
    bpm: 120,
    playing: true,
    songId: "5",
    low: 0.5,
    mid: 0.5,
    high: 0.5,
    cfx: 0,
    readAt: now,
    rate: 1
  });
  const tick = async () => {
    now += 100;
    vi.advanceTimersByTime(100);
    decks = decks.map((d) => d && { ...d, timeMs: d.timeMs + 100, readAt: now });
    (mix as unknown as { tick(): void }).tick();
    await vi.advanceTimersByTimeAsync(0);
  };
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i++) await tick();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    [connected, capacity, uploads, packets] = [true, 100_000, 0, []];
    const catalog = {
      segments: [{ id: 0, start: 0, stop: 30, name: "" }],
      maxSegments: 16,
      effects: [],
      fxdata: []
    };
    const wled = {
      canStream: () => true,
      showCapacity: () => capacity,
      status: () => ({ connected }),
      uploadShow: async () => (uploads++, true),
      streamTime: () => packets.push(now),
      streamSegments: () => packets.push(now),
      ownSegmentIds: () => [0],
      measuredDelayMs: () => 0,
      segmentOff: () => undefined,
      segmentsOffNow: async () => undefined,
      getCatalog: async () => catalog,
      setLayerSegments: () => true,
      onSegments: () => () => undefined,
      onOwnSegmentsChanged: () => () => undefined,
      cachedCatalog: () => undefined,
      takesWindows: () => false,
      takesGlides: () => false
    };
    mix = new DeckMixService(
      {
        getDecks: () => decks,
        deckTimeMs: (i: number, _now = 0, aheadMs = 0) => decks[i] && decks[i].timeMs + aheadMs
      } as never,
      { listRegions: () => regions } as never,
      wled as never,
      {
        isEnabled: () => true,
        listDevices: () => [device],
        placeOf: () => ({ flip: false }),
        effectFor: (_d: unknown, e: unknown) => e
      } as never,
      new LayerSegments(wled as never),
      {
        getSongDetails: async () => ({
          beatGrid: { bpm: 120, startOffsetMs: 0, beats: [] },
          encoderDelayMs: 0
        })
      } as never
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("uploads the show again when the strip restarted while the deck was empty", async () => {
    regions = [region("a", 0, 600_000)];
    decks = [deck(1000), null];
    await ticks(5);
    expect(uploads).toBe(1);
    decks = [null, null]; // rekordbox closed
    await ticks(10);
    connected = false; // the strip restarts: its uploaded shows are gone
    await ticks(50);
    connected = true;
    await ticks(10);
    decks = [deck(1000), null]; // rekordbox is back with the same song
    await ticks(30);
    expect(uploads).toBe(2);
  });

  // festival_fx hands the strip back to Home Assistant after 30 s without the app (HANDOVER_RELEASE_MS)
  it.each([
    ["uploaded", 100_000],
    ["live", 0]
  ])("keeps the strip through a 40 s gap of a playing song (%s show)", async (_name, bytes) => {
    capacity = bytes;
    regions = [region("a", 0, 5_000), region("b", 45_000, 60_000)];
    decks = [deck(0), null];
    await ticks(500);
    const silences = packets.slice(1).map((at, i) => at - packets[i]);
    expect(Math.max(...silences)).toBeLessThan(30_000);
  });
});
