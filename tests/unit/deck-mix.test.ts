import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { DeckMixService } from "@backend/nest/features/led/deck-mix.service";
import type { DeckState } from "@backend/nest/features/led/deck-reader.service";
import { DJ_LAYER_SEGMENT_NAME } from "@backend/nest/features/led/led.constants";
import type { LedService } from "@backend/nest/features/led/led.service";
import type { Region, WledDevice } from "@backend/nest/features/led/led.types";
import type { StreamSegment } from "@backend/nest/features/led/wled.stream";
import type { Phrase } from "@backend/nest/features/rekordbox-analysis-parser/anlz-phrases";
import { performance } from "perf_hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";

const device = { id: "dev", host: "10.0.0.5", name: "strip", latencyMs: 0 } as WledDevice;

const region = (songId: string, startMs: number, endMs: number): Region =>
  ({
    id: `${songId}-${startMs}`,
    songId,
    label: "",
    startMs,
    endMs,
    effect: {
      fx: 7,
      sx: 0,
      ix: 0,
      c1: 0,
      c2: 0,
      c3: 0,
      o1: false,
      o2: false,
      o3: false,
      pal: 0,
      bri: 200,
      col: [
        [1, 2, 3],
        [0, 0, 0],
        [0, 0, 0]
      ]
    }
  }) as Region;

const deck = (songId: string, timeMs: number, over: Partial<DeckState> = {}): DeckState => ({
  fader: 1,
  timeMs,
  bpm: 120,
  playing: true,
  songId,
  low: 0.5,
  mid: 0.5,
  high: 0.5,
  cfx: 0,
  readAt: performance.now(),
  rate: 1,
  ...over
});

const segment = (id: number, start: number, stop: number, name = "") => ({ id, start, stop, name });

describe("DeckMixService", () => {
  let palette = [
    [255, 0, 0],
    [0, 0, 255]
  ];
  let decks: (DeckState | null)[];
  let catalog: {
    segments: ReturnType<typeof segment>[];
    maxSegments: number;
    effects: string[];
    fxdata: string[];
  };
  /** Beat grids the fake rekordbox library has (others can't be read). */
  let grids: Record<
    string,
    {
      bpm: number;
      startOffsetMs: number;
      encoderDelayMs?: number;
      beats?: { offsetMs: number; bpm: number; beatWithinBar: number }[];
    }
  >;
  /** Phrases rekordbox has per song. */
  let phrases: Record<string, Partial<Phrase>[]>;
  let sent: StreamSegment[][];
  let showEnabled: boolean;
  let placeOf: LedService["placeOf"];
  let stage: LedService["stage"];
  const wled = {
    canStream: () => true,
    showCapacity: () => 0,
    ownSegmentIds: () => catalog.segments.filter((x) => !x.name).map((x) => x.id),
    measuredDelayMs: () => 0,
    segmentOff: vi.fn(),
    segmentsOffNow: vi.fn(async () => {}),
    streamSegments: vi.fn((_host: string, segs: StreamSegment[]) => sent.push(segs)),
    getCatalog: vi.fn(async () => catalog),
    setLayerSegments: vi.fn(),
    onSegments: () => () => {},
    onOwnSegmentsChanged: () => () => {},
    cachedCatalog: () => undefined,
    savedLedCount: () => null,
    takesWindows: () => false,
    takesGlides: () => false
  };
  const regions: Record<string, Region[]> = {
    songA: [region("songA", 0, 10_000)],
    songB: [region("songB", 0, 10_000)]
  };
  let mix: DeckMixService;
  let overlays: LayerSegments;
  const priv = () => ({
    tick: () => (mix as unknown as { tick(): void }).tick(),
    ensureLayers: async (d: WledDevice) => {
      overlays.ensure(d, DJ_LAYER_SEGMENT_NAME);
      await overlays.idle(d.host);
    }
  });
  const tick = () => {
    vi.advanceTimersByTime(100); // past the stream interval
    priv().tick();
    return sent.at(-1) ?? [];
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(performance, "now").mockImplementation(() => 0);
    decks = [deck("songA", 1000), null];
    catalog = {
      segments: [segment(0, 0, 30), segment(1, 30, 60)],
      maxSegments: 16,
      effects: ["Solid", "Fest Pulse Wave", "Fest Bump"],
      fxdata: ["", "", ""]
    };
    grids = {};
    phrases = {};
    sent = [];
    showEnabled = true;
    placeOf = () => ({ flip: false });
    stage = null;
    wled.streamSegments.mockClear();
    wled.segmentOff.mockClear();
    wled.setLayerSegments.mockClear();
    const reader = {
      getDecks: () => decks,
      deckTimeMs: (i: number, _now = 0, aheadMs = 0) => decks[i] && decks[i].timeMs + aheadMs
    };
    const timeline = {
      listRegions: (songId: string) => regions[songId] ?? [],
      getSongSettings: () => ({ palette })
    };
    const show = {
      isEnabled: () => showEnabled,
      holdScans: () => undefined,
      listDevices: () => [device],
      get stage() {
        return stage;
      },
      placeOf: (...args: Parameters<LedService["placeOf"]>) => placeOf(...args),
      effectFor: (_device: unknown, effect: unknown) => effect
    };
    mix = new DeckMixService(
      reader as never,
      timeline as never,
      wled as never,
      show as never,
      (overlays = new LayerSegments(wled as never)),
      {
        getSongDetails: async (id: string) => {
          const grid = grids[String(id)];
          if (!grid) throw new Error("not found");
          const { encoderDelayMs = 0, ...beatGrid } = grid;
          return {
            beatGrid: { beats: [], ...beatGrid },
            encoderDelayMs,
            phrases: phrases[id] && { phrases: phrases[id] }
          };
        }
      } as never
    );
  });

  it("plays deck 1 on the strip's own segments", () => {
    const segs = tick();
    expect(segs.map((s) => s.segId).sort()).toEqual([0, 1]);
    expect(segs[0].effect).toMatchObject({ fx: 7, bri: 200 });
  });

  it("plays a region for a strip group on the group's segments only", () => {
    placeOf = (_device, segId, group) => (group && segId === 0 ? null : { flip: false });
    regions.grouped = [{ ...region("grouped", 0, 10_000), stripGroup: "g" }];
    decks[0] = deck("grouped", 1000);
    expect(tick().map((s) => s.segId)).toEqual([1]);
  });

  it("dims a layer by its channel fader", () => {
    decks[0] = deck("songA", 1000, { fader: 0.5 });
    expect(tick()[0].effect!.bri).toBe(100);
  });

  it("dims a layer by the sum of its EQ knobs, full at the centers", () => {
    decks[0] = deck("songA", 1000, { low: 0, mid: 0.5, high: 0.25 });
    expect(tick()[0].effect!.bri).toBe(100); // 0.75 of 1.5
    decks[0] = deck("songA", 1000, { fader: 0.5, low: 1, mid: 1, high: 1 });
    expect(tick()[0].effect!.bri).toBe(100); // boosts never pass full; times the fader
  });

  it("dims a deck's lights with its CFX knob turned either way", () => {
    for (const cfx of [-0.5, 0.5]) {
      decks[0] = deck("songA", 1000, { cfx });
      expect(tick()[0].effect).toMatchObject({ bri: 100, col: regions.songA[0].effect.col });
    }
    decks[0] = deck("songA", 1000, { cfx: 1 });
    expect(tick()[0].effect!.bri).toBe(0);
  });

  it("freezes the last look when the music stops, and keeps sending it", () => {
    const lit = tick();
    decks[0] = deck("songA", 1000, { playing: false });
    expect(tick()).toEqual(lit);
    // Home Assistant would take a strip back after 30 s of silence
    vi.mocked(performance.now).mockReturnValue(60_000);
    const before = sent.length;
    expect(tick()).toEqual(lit);
    expect(sent.length).toBe(before + 1);
    // the next song is loaded, then listened to with its fader down
    decks[0] = deck("songB", 20_000, { playing: false });
    expect(tick()).toEqual(lit);
    decks[0] = deck("songB", 20_000, { fader: 0 });
    expect(tick()).toEqual(lit);
    decks[0] = deck("songB", 20_000); // heard: past its only region
    expect(tick()).toEqual([{ segId: 0 }, { segId: 1 }]);
  });

  it("holds a frozen clock effect at the position it stopped at", async () => {
    grids.clock = { bpm: 120, startOffsetMs: 0 };
    const base = region("clock", 0, 10_000);
    regions.clock = [{ ...base, effect: { ...base.effect, clock: true, period: 4 } }];
    decks[0] = deck("clock", 1000);
    tick();
    await vi.advanceTimersByTimeAsync(0); // the beat grid is read
    const { clock, hold } = tick()[0];
    expect(hold).toBeUndefined();
    decks[0] = deck("clock", 0, { playing: false }); // back at the cue point
    expect(tick()[0]).toMatchObject({ clock, hold: true });
  });

  it("stays dark when the deck was faded out before it stopped", () => {
    tick();
    decks[0] = deck("songA", 1000, { fader: 0 });
    expect(tick()).toEqual([{ segId: 0 }, { segId: 1 }]);
    decks[0] = deck("songA", 1000, { playing: false });
    expect(tick()).toEqual([{ segId: 0 }, { segId: 1 }]);
  });

  it("freezes nothing from before DJ mode was switched on again", () => {
    tick();
    mix.setEnabled(true);
    mix.setEnabled(false);
    mix.setEnabled(true);
    decks[0] = deck("songA", 1000, { playing: false });
    sent = [];
    tick();
    expect(sent).toEqual([]);
    mix.setEnabled(false);
  });

  it("creates deck 2 layer segments after the existing ones", async () => {
    await priv().ensureLayers(device);
    const layers = wled.setLayerSegments.mock.calls[0][1];
    expect(layers).toEqual([
      { id: 2, start: 0, stop: 30, name: DJ_LAYER_SEGMENT_NAME, blendMode: 10 },
      { id: 3, start: 30, stop: 60, name: DJ_LAYER_SEGMENT_NAME, blendMode: 10 }
    ]);
  });

  it("plays deck 2 on its layer segments, the strip's own light under them off", async () => {
    await priv().ensureLayers(device);
    decks = [null, deck("songB", 500)];
    const segs = tick();
    expect(segs.filter((s) => s.effect).map((s) => s.segId)).toEqual([2, 3]);
    // Home Assistant's light would shine through the first song of the night
    expect(segs.filter((s) => !s.effect).map((s) => s.segId)).toEqual([0, 1]);
  });

  it("switches a stopped deck off while the other one plays, told again and again", async () => {
    await priv().ensureLayers(device);
    tick();
    decks = [deck("songA", 1000, { playing: false }), deck("songC", 1000)];
    // the strip may miss any of the packets (WiFi)
    for (let i = 0; i < 10; i++) expect(tick()).toEqual([{ segId: 0 }, { segId: 1 }]);
  });

  it("reuses layer segments named by an earlier session", async () => {
    catalog.segments.push(segment(5, 0, 30, DJ_LAYER_SEGMENT_NAME));
    await priv().ensureLayers(device);
    const layers = wled.setLayerSegments.mock.calls[0][1] as { id: number }[];
    expect(layers.map((l) => l.id)).toEqual([5, 2]); // 2: the free one, WLED fills it
  });

  it("gives up (and retries later) when the device has too few segments", async () => {
    catalog.maxSegments = 3;
    await priv().ensureLayers(device);
    expect(wled.setLayerSegments).not.toHaveBeenCalled();
    await priv().ensureLayers(device);
    expect(wled.getCatalog).toHaveBeenCalledTimes(1); // waits LAYER_RETRY_MS
  });

  it("switches everything off while the show is off", () => {
    tick();
    showEnabled = false;
    priv().tick();
    expect(sent.at(-1)).toEqual([{ segId: 0 }, { segId: 1 }]);
    expect(wled.segmentOff.mock.calls.map((c) => c[1])).toEqual([0, 1]);
  });

  it("multiplies a darkening layer, as the app's own playback does", () => {
    const dark = region("dark", 0, 10_000);
    regions.dark = [{ ...dark, layer: 1, effect: { ...dark.effect, blend: "darken" } }];
    overlays.get = (_host, _name, segId) => segId + 2;
    decks[0] = deck("dark", 1000);
    expect(tick().map((s) => [s.segId, s.multiply])).toEqual([
      [2, true],
      [3, true]
    ]);
  });

  it("follows a beat grid corrected in rekordbox once the song is loaded again", async () => {
    grids["6"] = { bpm: 60, startOffsetMs: 0 };
    regions["6"] = [region("6", 0, 10_000)];
    const grid = () =>
      (mix as unknown as { gridOf(id: string): { fit: { bpm: number } } | null }).gridOf("6")?.fit
        .bpm;
    const load = async (d: DeckState | null) => {
      decks = [d, null];
      tick();
      await vi.advanceTimersByTimeAsync(0);
    };
    await load(deck("6", 1000));
    expect(grid()).toBe(60);
    grids["6"] = { bpm: 120, startOffsetMs: 0 };
    await load(null);
    await load(deck("6", 1000));
    expect(grid()).toBe(120);
  });

  describe("songs without a show", () => {
    /** Lets the background catalog / beat grid reads finish. */
    const settle = async () => {
      tick();
      await vi.advanceTimersByTimeAsync(0);
    };

    it("plays a pulse on the beat on every segment of the strip", async () => {
      decks = [deck("songX", 1000), null];
      await settle();
      const segs = tick();
      expect(segs.map((s) => s.segId).sort()).toEqual([0, 1]);
      expect(segs[0].effect).toMatchObject({ fx: 2, clock: true, period: 2 });
      // no beat grid: the deck's tempo, from the song start (1000 ms = 2 beats = 1 cycle)
      expect(segs[0].clock).toEqual({ periodMs: 1000, position: 1 });
    });

    it("counts the pitch once without a beat grid, and keeps the song's tempo", async () => {
      decks = [deck("songX", 1000, { bpm: 126, rate: 1.05 }), null];
      await settle();
      expect(tick()[0].clock!.position).toBeCloseTo(1); // 1000 ms at its own 120 BPM
      expect(tick()[0].clock!.periodMs).toBeCloseTo(120000 / 126); // as heard
      for (let ms = 400; ms <= 2400; ms += 400) {
        vi.mocked(performance.now).mockImplementation(() => ms);
        decks = [deck("songX", 1000, { bpm: 126, rate: 1.05 }), null]; // read again: it moves
        tick();
      }
      decks = [deck("songX", 1000, { bpm: 132, rate: 1.06 }), null];
      expect(tick()[0].clock!.position).toBeCloseTo(1); // the slider moves no beat
    });

    it("goes by the tempo slider, not the noisy measured speed, when it is known", async () => {
      decks = [deck("songX", 1000, { bpm: 120, rate: 0.98, pitch: 1 }), null];
      await settle();
      expect(tick()[0].clock!.position).toBeCloseTo(1);
    });

    it("takes the tempo only from a deck that plays at a settled speed", async () => {
      const at = (ms: number, over: Partial<DeckState>) => {
        vi.mocked(performance.now).mockImplementation(() => ms);
        decks = [deck("songX", 1000, { bpm: 126, ...over }), null];
        return tick()[0]?.clock?.position;
      };
      // a short play, a pause, then on: the measured speed still says 1
      at(0, { rate: 1 });
      await settle();
      at(100, { playing: false });
      at(3000, { rate: 1 });
      for (let ms = 3400; ms <= 6000; ms += 400) at(ms, { rate: 1.05 });
      expect(at(6100, { rate: 1.06 })).toBeCloseTo(1); // kept: its own 120 BPM, not 126
    });

    it("guesses a drop when the bass comes back after a build-up, not after a quick swipe", async () => {
      decks = [deck("songX", 1000), null];
      await settle();
      const period = () => tick()[0].effect!.period;
      decks[0] = deck("songX", 1000, { low: 0.1 });
      expect(period()).toBe(2);
      vi.mocked(performance.now).mockImplementation(() => 1000);
      decks[0] = deck("songX", 1000, { low: 0.5 });
      expect(period()).toBe(2); // a 1 s cut: a swipe
      decks[0] = deck("songX", 1000, { low: 0.1 });
      period();
      vi.mocked(performance.now).mockImplementation(() => 4000);
      decks[0] = deck("songX", 1000, { low: 0.5 });
      expect(period()).toBe(1); // a 3 s build-up: the drop
      decks[0] = deck("songX", 1000, { low: 0.1 });
      expect(period()).toBe(2); // the bass cut again ends it
    });

    it("follows rekordbox's phrases in the song's colors", async () => {
      grids.songX = { bpm: 120, startOffsetMs: 0 };
      phrases.songX = [
        { kind: "up", beat: 1, endBeat: 33 },
        { kind: "chorus", beat: 33, endBeat: 65 }
      ];
      decks = [deck("songX", 15_000), null];
      await settle();
      // no meter on this strip: the groove look, in the build's accent color
      expect(tick()[0].effect).toMatchObject({
        period: 2,
        col: [
          [0, 0, 255],
          [0, 0, 0],
          [0, 0, 0]
        ]
      });
      decks = [deck("songX", 16_000), null]; // beat 33, by 120 BPM
      expect(tick()[0].effect).toMatchObject({
        period: 1,
        bri: 255,
        col: [
          [255, 0, 0],
          [0, 0, 0],
          [0, 0, 0]
        ]
      });
    });

    it("changes the look just before the beat, so a drop's look doesn't hit once more", async () => {
      grids.songX = { bpm: 120, startOffsetMs: 0 };
      phrases.songX = [
        { kind: "chorus", beat: 1, endBeat: 34 },
        { kind: "verse", beat: 34, endBeat: 65 }
      ];
      decks = [deck("songX", 16_460), null];
      await settle();
      expect(tick()[0].effect!.period).toBe(1);
      decks = [deck("songX", 16_480), null];
      expect(tick()[0].effect!.period).toBe(2);
      // the groove starts on the grid's beat 33: its 2-beat pulse hits there
      decks = [deck("songX", 16_500), null];
      expect(tick()[0].clock!.position % 1).toBeCloseTo(0);
    });

    it("takes the colors picked while the song plays, also after its show was deleted", async () => {
      grids.songD = { bpm: 120, startOffsetMs: 0 };
      regions.songD = [region("songD", 0, 60_000)];
      decks = [deck("songD", 1000), null];
      await settle();
      regions.songD = [];
      vi.mocked(performance.now).mockImplementation(() => 3000);
      await settle(); // the effect list
      expect(tick()[0].effect!.col[0]).toEqual([255, 0, 0]);
      const before = palette;
      palette = [[0, 255, 0], before[1]];
      vi.mocked(performance.now).mockImplementation(() => 6000);
      expect(tick()[0].effect!.col[0]).toEqual([0, 255, 0]);
      palette = before;
    });

    it("waits for the song's phrases before it lights anything", async () => {
      decks = [deck("songA", 1000), null];
      await settle(); // the effect list is known
      grids.songX = { bpm: 120, startOffsetMs: 0 };
      decks = [deck("songX", 1000), null];
      expect(tick().every((s) => !s.effect)).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(tick()[0].effect).toBeTruthy();
    });

    it("plays deck 2's generic look on its layer segments", async () => {
      decks = [null, deck("songX", 1000)];
      await settle();
      await overlays.idle(device.host);
      const segs = tick();
      expect(segs.filter((s) => s.effect).map((s) => s.segId)).toEqual([2, 3]);
    });

    it("leaves the strip dark while its effect list isn't known", () => {
      decks = [deck("songX", 1000), null];
      expect(tick()).toEqual([]);
    });
  });

  it("counts cycles in the song's own beats on a pitched deck", async () => {
    const base = region("3", 0, 10_000);
    regions["3"] = [{ ...base, effect: { ...base.effect, clock: true, period: 1 } }];
    grids["3"] = { bpm: 120, startOffsetMs: 0 };
    decks = [deck("3", 1000, { bpm: 126 }), null];
    tick();
    await vi.advanceTimersByTimeAsync(0);
    const clock = tick()[0].clock!;
    expect(clock.position).toBeCloseTo(2); // 1000 ms of the song at 120 BPM
    expect(clock.periodMs).toBeCloseTo(60000 / 126); // the beat as heard
  });

  it("keeps the deck's speed when a strip is sent the state past a tempo change", async () => {
    // 4 beats at 120 BPM, then 60: the change is at 2000 ms
    const beats = [0, 500, 1000, 1500, 2000, 3000, 4000].map((offsetMs, i) => ({
      offsetMs,
      bpm: i < 4 ? 120 : 60,
      beatWithinBar: (i % 4) + 1
    }));
    grids["7"] = { bpm: 120, startOffsetMs: 0, beats };
    regions["7"] = [region("7", 0, 10_000)];
    regions["7"][0].effect = { ...regions["7"][0].effect, clock: true, period: 1 };
    decks = [deck("7", 1950), null];
    tick();
    await vi.advanceTimersByTimeAsync(0);
    device.latencyMs = 100;
    const clock = tick()[0].clock!;
    device.latencyMs = 0;
    expect(clock.position).toBeCloseTo(4.05);
    expect(clock.periodMs).toBeCloseTo(1000); // a beat at 60 BPM, the deck unpitched
  });

  it("plays regions on the decoded audio's time line: the deck position minus the encoder delay", async () => {
    const base = region("4", 1000, 10_000);
    regions["4"] = [{ ...base, effect: { ...base.effect, clock: true, period: 1 } }];
    grids["4"] = { bpm: 120, startOffsetMs: 0, encoderDelayMs: 50 };
    decks = [deck("4", 0), null];
    tick();
    await vi.advanceTimersByTimeAsync(0); // the beat grid is read
    // rekordbox at 1030 ms = 980 ms of the decoded audio: the region (from 1000) not yet
    decks = [deck("4", 1030), null];
    tick();
    expect(sent).toEqual([]);
    decks = [deck("4", 1550), null];
    const clock = tick()[0].clock!;
    expect(clock.position).toBeCloseTo(1); // 500 ms into the region at 120 BPM
  });

  it("holds the lights of a deck held by its platter", async () => {
    regions["6"] = [region("6", 0, 10_000)];
    regions["6"][0].effect = { ...regions["6"][0].effect, clock: true, period: 1 };
    grids["6"] = { bpm: 120, startOffsetMs: 0 };
    decks = [deck("6", 1000), null];
    expect(tick()[0].hold).toBeFalsy();
    vi.mocked(performance.now).mockReturnValue(200);
    expect(tick()[0].hold).toBeFalsy();
    vi.mocked(performance.now).mockReturnValue(600);
    expect(tick()[0].hold).toBe(true);
    decks = [deck("6", 1100), null]; // let go
    expect(tick()[0].hold).toBeFalsy();
  });

  it("stops a strip where its own clock has run on to since the last packet, not back", () => {
    regions["7"] = [region("7", 0, 10_000)];
    regions["7"][0].effect = { ...regions["7"][0].effect, clock: true, period: 4 };
    grids["7"] = { bpm: 120, startOffsetMs: 0 };
    decks = [deck("7", 1000, { bpm: 120 }), null];
    vi.mocked(performance.now).mockReturnValue(200);
    tick();
    const { position } = tick()[0].clock!;
    vi.mocked(performance.now).mockReturnValue(300);
    const stopped = tick()[0];
    expect(stopped.hold).toBe(true);
    expect(stopped.clock!.position).toBeCloseTo(position + 100 / 2000);
    vi.mocked(performance.now).mockReturnValue(500);
    expect(tick()[0].clock!.position).toBe(stopped.clock!.position); // and stays there
    decks = [deck("7", 1000, { playing: false }), null];
    expect(tick()[0]).toMatchObject({ hold: true, clock: stopped.clock }); // frozen: the same
  });

  it("uploads a deck's show once the device takes shows, then streams only the deck's time", async () => {
    const w = wled as unknown as Record<string, unknown>;
    const uploads: Buffer[] = [];
    const times: unknown[][] = [];
    let connected = true;
    Object.assign(w, {
      showCapacity: () => 100_000,
      status: () => ({ connected }),
      uploadShow: async (_host: string, body: Buffer) => (uploads.push(body), true),
      streamTime: (_host: string, t: unknown[]) => times.push(t)
    });
    try {
      grids["5"] = { bpm: 120, startOffsetMs: 0, encoderDelayMs: 50 };
      regions["5"] = [region("5", 0, 10_000)];
      decks = [deck("5", 1000, { bpm: 126, playing: false }), null]; // loaded, not playing yet
      tick();
      await vi.advanceTimersByTimeAsync(0); // the beat grid is read
      tick(); // builds and uploads
      await vi.advanceTimersByTimeAsync(0);
      expect(uploads).toHaveLength(1);
      decks = [deck("5", 1000, { bpm: 126, fader: 0.5 }), null];
      sent = [];
      tick();
      expect(sent).toEqual([]); // nothing live: the device plays the show
      expect(times.at(-1)).toEqual([
        expect.objectContaining({ deck: 0, playing: true, level: 0.5, songMs: 950, rate: 1.05 })
      ]);
      decks = [deck("5", 1000, { bpm: 126, fader: 0.5, cfx: 0.5 }), null];
      tick();
      expect(times.at(-1)).toEqual([expect.objectContaining({ level: 0.25 })]);
      expect(uploads).toHaveLength(1); // unchanged show: not sent again

      // its socket is down: sent once it is back, not over and over meanwhile
      connected = false;
      for (let i = 0; i < 3; i++) {
        tick();
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(uploads).toHaveLength(1);
      connected = true;
      tick();
      await vi.advanceTimersByTimeAsync(0);
      tick();
      expect(uploads).toHaveLength(2);
      uploads.pop();

      // paused: the strip's own show ends, its look is streamed on, frozen
      decks = [deck("5", 1000, { bpm: 126, playing: false }), null];
      const playing = times.length;
      for (let i = 0; i < 8; i++) tick();
      expect(times.length).toBe(playing + 5); // told five times, as packets may be lost
      expect(times.at(-1)).toEqual([]);
      expect(tick().filter((s) => s.effect)).toHaveLength(2);
      expect(times.length).toBe(playing + 5);
      decks = [deck("5", 1000, { bpm: 126, fader: 0.5 }), null];
      tick();
      expect(times.at(-1)).toHaveLength(1);
      expect(uploads).toHaveLength(1);

      // a song slowing down to 60 BPM: the deck still plays it at its own speed
      const slowing = [120, 120, 60, 60].map((bpm, i) => ({ bpm, offsetMs: i * 500 }));
      grids["7"] = { bpm: 120, startOffsetMs: 0, beats: slowing } as never;
      regions["7"] = [region("7", 0, 10_000)];
      decks = [deck("7", 3000, { bpm: 60 }), null];
      for (let i = 0; i < 3; i++) {
        tick();
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(times.at(-1)).toEqual([expect.objectContaining({ songMs: 3000, rate: 1 })]);
      decks = [deck("5", 1000, { bpm: 126, fader: 0.5 }), null];
      for (let i = 0; i < 3; i++) {
        tick();
        await vi.advanceTimersByTimeAsync(0);
      }
      uploads.splice(1);

      // a hand on the platter: live, as the device's own clock would run on
      vi.mocked(performance.now).mockReturnValue(600);
      tick();
      expect(times.at(-1)).toEqual([]);
      expect(sent.at(-1)!.length).toBeGreaterThan(0);
      sent = [];

      // a layer added whose overlay can't be made: live, the old show isn't uploaded again
      const before = regions["5"];
      regions["5"] = [...before, { ...region("5", 0, 10_000), id: "over", layer: 1 }];
      vi.mocked(performance.now).mockReturnValue(5000); // regions are read again
      decks = [deck("5", 1000, { bpm: 126, fader: 0.5 }), null];
      overlays.ensure = () => undefined;
      for (let i = 0; i < 5; i++) {
        tick();
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(uploads).toHaveLength(1);
      expect(sent.at(-1)!.length).toBeGreaterThan(0);
      regions["5"] = before;
      vi.mocked(performance.now).mockReturnValue(10_000);
      tick();
      await vi.advanceTimersByTimeAsync(0);
      decks = [null, null];
      tick();
      expect(times.at(-1)).toEqual([]); // the deck is gone: the device stops the show
    } finally {
      Object.assign(w, { showCapacity: () => 0 });
    }
  });

  it("uploads a deck's show again at once when the strips change places", async () => {
    const uploads: Buffer[] = [];
    Object.assign(wled, {
      showCapacity: () => 100_000,
      status: () => ({ connected: true }),
      takesWindows: () => true,
      uploadShow: async (_host: string, body: Buffer) => (uploads.push(body), true),
      streamTime: vi.fn()
    });
    try {
      grids["8"] = { bpm: 120, startOffsetMs: 0 };
      regions["8"] = [{ ...region("8", 0, 10_000), spread: "flow" }];
      placeOf = () => ({ flow: { from: 0, to: 100, total: 200 }, flip: false });
      decks = [deck("8", 1000), null];
      const ticks = async () => {
        for (let i = 0; i < 3; i++) {
          tick();
          await vi.advanceTimersByTimeAsync(0);
        }
      };
      await ticks();
      expect(uploads).toHaveLength(1);
      placeOf = () => ({ flow: { from: 100, to: 200, total: 200 }, flip: false });
      stage = {} as never;
      sent = [];
      tick(); // the old places are not played any more
      expect(sent.at(-1)?.length).toBeGreaterThan(0);
      await ticks();
      expect(uploads).toHaveLength(2);
    } finally {
      Object.assign(wled, { showCapacity: () => 0, takesWindows: () => false });
    }
  });

  it("uploads the shows again after the computer slept: the strips may have restarted", async () => {
    const uploads: Buffer[] = [];
    Object.assign(wled, {
      showCapacity: () => 100_000,
      status: () => ({ connected: true }),
      uploadShow: async (_host: string, body: Buffer) => (uploads.push(body), true),
      streamTime: vi.fn()
    });
    try {
      grids["8"] = { bpm: 120, startOffsetMs: 0 };
      regions["8"] = [region("8", 0, 10_000)];
      decks = [deck("8", 1000), null];
      const ticks = async () => {
        for (let i = 0; i < 3; i++) {
          tick();
          await vi.advanceTimersByTimeAsync(0);
        }
      };
      await ticks();
      expect(uploads).toHaveLength(1);
      await mix.shutdown();
      await ticks();
      expect(uploads).toHaveLength(2);
    } finally {
      Object.assign(wled, { showCapacity: () => 0 });
    }
  });

  it("plays live while an edited show uploads, and switches off a deck faded out just then", async () => {
    const times: { hash: number }[][] = [];
    let taken: (ok: boolean) => void = () => {};
    const w = wled as unknown as Record<string, unknown>;
    Object.assign(w, {
      showCapacity: () => 100_000,
      status: () => ({ connected: true }),
      uploadShow: () => new Promise((resolve) => (taken = resolve)),
      streamTime: (_host: string, t: { hash: number }[]) => times.push(t)
    });
    try {
      grids["8"] = { bpm: 120, startOffsetMs: 0 };
      regions["8"] = [region("8", 0, 10_000)];
      decks = [deck("8", 1000), null];
      tick();
      await vi.advanceTimersByTimeAsync(0);
      tick();
      taken(true);
      await vi.advanceTimersByTimeAsync(0);
      tick();
      expect(times.at(-1)).toHaveLength(1); // the strip plays its show

      // the strip holds the new show before the app hears of it: naming the old one lit nothing
      regions["8"] = [region("8", 0, 9000)];
      vi.mocked(performance.now).mockReturnValue(3000);
      decks = [deck("8", 1000), null];
      tick();
      tick();
      expect(times.at(-1)).toEqual([]);
      expect(sent.at(-1)!.filter((s) => s.effect)).toHaveLength(2);

      decks = [deck("8", 1000, { fader: 0 }), null];
      taken(true);
      await vi.advanceTimersByTimeAsync(0);
      sent = [];
      tick();
      expect(sent.at(-1)).toEqual([{ segId: 0 }, { segId: 1 }]);
    } finally {
      Object.assign(w, { showCapacity: () => 0 });
    }
  });

  it("keeps sending when Windows sets its clock back", () => {
    tick();
    vi.setSystemTime(Date.now() - 3500);
    priv().tick();
    expect(sent).toHaveLength(2);
  });

  it("sets no layer segments up while nothing plays (the strip is Home Assistant's)", () => {
    const ensure = vi.spyOn(overlays, "ensure");
    decks = [deck("songA", 1000, { playing: false }), null];
    tick();
    expect(ensure).not.toHaveBeenCalled();
    decks = [deck("songA", 1000), null];
    tick();
    expect(ensure).toHaveBeenCalled();
  });

  it("makes deck 1's layers before deck 2's, where the strip has room for all", () => {
    const cached = vi.spyOn(wled, "cachedCatalog").mockImplementation(() => catalog as never);
    const made = () => {
      const ensure = vi.spyOn(overlays, "ensure").mockClear();
      tick();
      return [...new Set(ensure.mock.calls.map(([, name]) => name))];
    };
    expect(made()).toEqual(["LEDroom layer 2", "LEDroom layer 3", DJ_LAYER_SEGMENT_NAME]);
    catalog.maxSegments = 7; // two own segments, three sets over them: eight
    expect(made()).toEqual([DJ_LAYER_SEGMENT_NAME]);
    cached.mockRestore();
  });
});
