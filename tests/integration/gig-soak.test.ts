import { DeckMixService } from "@backend/nest/features/led/deck-mix.service";
import type { DeckState } from "@backend/nest/features/led/deck-reader.service";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import type { Region, WledDevice } from "@backend/nest/features/led/led.types";
import type { StreamSegment } from "@backend/nest/features/led/wled.stream";
import { performance } from "perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Gig rehearsal: an hour-long DJ set in DJ mode, played against fakes of
 * rekordbox and the strip, with the faults a night brings (rekordbox closing,
 * the strip dropping off the network and booting slowly, the show switched off
 * for a moment). Checks the strip never misses packets while music plays, never
 * gets a broken value, ends dark, and that nothing is asked again and again.
 */

const SET_MS = 60 * 60_000;
const SONG_MS = 3 * 60_000;
/** The next song starts this long before the current one ends; the faders cross over 16 s. */
const OVERLAP_MS = 30_000;
const CROSSFADE_MS = 16_000;
const STEP_MS = 50;
/** Longest silence allowed while music plays and nothing is broken (2 stream intervals + slack). */
const MAX_GAP_MS = 60;

const device = { id: "dev", host: "10.0.0.9", name: "booth", latencyMs: 0 } as WledDevice;
const EFFECTS = ["Solid", "Fest Pulse Wave", "Fest Bump", "Fest Strobe"];

/** Seeded random numbers, so a failing run can be replayed. */
function seeded(seed: number) {
  return () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
}

/** A show of 16-bar regions, with a second layer on every other block. */
function show(songId: string): Region[] {
  const regions: Region[] = [];
  const blockMs = 32_000;
  for (let start = 0, n = 0; start < SONG_MS; start += blockMs, n++) {
    for (const layer of n % 2 ? [0, 1] : [0]) {
      regions.push({
        id: `${songId}-${n}-${layer}`,
        songId,
        label: "block",
        startMs: start,
        endMs: start + blockMs,
        layer,
        effect: { ...DEFAULT_WLED_EFFECT, fx: 2 + (n % 2), clock: true, period: 1 }
      } as Region);
    }
  }
  return regions;
}

describe("gig rehearsal (DJ mode soak)", () => {
  afterEach(() => vi.useRealTimers());

  it("plays an hour-long set with faults without gaps, broken values or runaway requests", async () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "now").mockImplementation(() => Date.now());
    const start = Date.now();
    const random = seeded(7);

    // every other song has a show; the others play the generic look
    const songs = Array.from({ length: Math.ceil(SET_MS / (SONG_MS - OVERLAP_MS)) + 1 }, (_, i) =>
      String(100 + i)
    );
    const shows = new Map(songs.filter((_, i) => i % 2 === 0).map((id) => [id, show(id)]));
    const tempos = new Map(songs.map((id) => [id, 124 + Math.round(random() * 6)]));

    let decks: (DeckState | null)[] = [null, null];
    let online = true;
    let showOn = true;
    let catalogAsks = 0;
    let listReads = 0;
    const gridReads = new Map<string, number>();
    const packets: { at: number; segments: StreamSegment[] }[] = [];

    const wled = {
      canStream: () => online,
      segmentOff: () => undefined,
      segmentsOffNow: async () => undefined,
      canStreamAhead: () => false,
      showCapacity: () => 0,
      measuredDelayMs: () => 4,
      streamSegments: (_host: string, segments: StreamSegment[]) =>
        packets.push({ at: Date.now() - start, segments }),
      // the strip boots slowly: its first two answers fail
      getCatalog: async () => {
        if (++catalogAsks <= 2) throw new Error("timeout");
        return {
          effects: EFFECTS,
          fxdata: EFFECTS.map(() => ""),
          segments: [
            { id: 0, start: 0, stop: 60 },
            { id: 1, start: 60, stop: 120 }
          ],
          maxSegments: 16
        };
      },
      setLayerSegments: vi.fn(),
      ownSegmentIds: () => [0, 1],
      onSegments: () => () => {},
      onOwnSegmentsChanged: () => () => {},
      cachedCatalog: () => undefined,
      savedLedCount: () => null,
      takesWindows: () => false
    };
    const overlays = new LayerSegments(wled as never);
    const mix = new DeckMixService(
      {
        getDecks: () => decks,
        deckTimeMs: (i: number, _now = 0, aheadMs = 0) => decks[i] && decks[i].timeMs + aheadMs
      } as never,
      {
        listRegions: (songId: string) => {
          listReads++;
          return shows.get(songId) ?? [];
        },
        getSongSettings: () => null
      } as never,
      wled as never,
      {
        isEnabled: () => showOn,
        holdScans: () => undefined,
        listDevices: () => [device],
        placeOf: () => ({ flip: false }),
        effectFor: (_device: unknown, effect: unknown) => effect
      } as never,
      overlays,
      {
        getSongDetails: async (songId: string) => {
          gridReads.set(songId, (gridReads.get(songId) ?? 0) + 1);
          return {
            beatGrid: { bpm: tempos.get(songId)!, startOffsetMs: 120, beats: [] },
            encoderDelayMs: 0
          };
        }
      } as never
    );

    /** What the decks look like at set time `t`: song k starts on deck k % 2. */
    const decksAt = (t: number): (DeckState | null)[] => {
      const next: (DeckState | null)[] = [null, null];
      const every = SONG_MS - OVERLAP_MS;
      for (let k = Math.max(0, Math.floor(t / every) - 1); k <= Math.floor(t / every); k++) {
        const songT = t - k * every;
        if (songT < 0 || songT >= SONG_MS) continue;
        const songId = songs[k];
        // fader up over CROSSFADE_MS when it starts (not the first song), down at its end
        const fadeIn = k === 0 ? 1 : Math.min(1, songT / CROSSFADE_MS);
        const fadeOut = Math.min(1, (SONG_MS - songT) / CROSSFADE_MS);
        // build-up: bass cut 8 s before the drop at 1:00
        const low = songT > 52_000 && songT < 60_000 ? 0.05 : 0.5;
        const pitch = 1 + (k % 3) * 0.02;
        next[k % 2] = {
          fader: Math.min(fadeIn, fadeOut),
          timeMs: songT,
          bpm: tempos.get(songId)! * pitch,
          playing: true,
          songId,
          low,
          mid: 0.5,
          high: 0.5,
          // a CFX sweep through each song's breakdown
          cfx: songT > 120_000 && songT < 128_000 ? Math.sin((songT - 120_000) / 1000) : 0,
          readAt: Date.now(),
          rate: pitch
        };
      }
      return next;
    };

    // the faults of the night (set time, ms)
    const rekordboxGone = (t: number) => t >= 20 * 60_000 && t < 20 * 60_000 + 10_000;
    const stripGone = (t: number) => t >= 30 * 60_000 && t < 30 * 60_000 + 30_000;
    const showOff = (t: number) => t >= 40 * 60_000 && t < 40 * 60_000 + 5_000;

    mix.setEnabled(true);
    const expectedLive: number[] = [];
    for (let t = 0; t < SET_MS; t += STEP_MS) {
      decks = rekordboxGone(t) ? [null, null] : decksAt(t);
      online = !stripGone(t);
      showOn = !showOff(t);
      const playing = decks.some((d) => d?.playing && d.fader > 0);
      if (playing && online && showOn) expectedLive.push(t);
      await vi.advanceTimersByTimeAsync(STEP_MS);
    }
    // the set is over: decks stop
    decks = decksAt(SET_MS + SONG_MS).map((d) => d && { ...d, playing: false });
    await vi.advanceTimersByTimeAsync(200);
    mix.setEnabled(false);

    // nothing broken was ever sent
    const known = new Set([0, 1, 2, 3, 4, 5, 6, 7]);
    for (const { segments } of packets) {
      for (const s of segments) {
        expect(known.has(s.segId)).toBe(true);
        if (!s.effect) continue;
        expect(s.effect.bri! >= 0 && s.effect.bri! <= 255).toBe(true);
        expect(s.effect.col.flat().every((v) => v >= 0 && v <= 255)).toBe(true);
        if (s.clock) {
          expect(Number.isFinite(s.clock.position)).toBe(true);
          expect(s.clock.periodMs).toBeGreaterThan(0);
        }
      }
    }

    // no gaps while music plays (after the strip's slow boot and the overlay setup)
    const times = packets.map((p) => p.at);
    let gaps = 0;
    let worst = 0;
    let i = 0;
    for (const t of expectedLive) {
      if (t < 15_000) continue;
      while (i < times.length && times[i] < t) i++;
      const gap = (times[i] ?? Infinity) - t;
      worst = Math.max(worst, gap);
      if (gap > MAX_GAP_MS) gaps++;
    }
    expect({ gaps, worst }).toEqual({ gaps: 0, worst: expect.any(Number) });
    expect(worst).toBeLessThanOrEqual(MAX_GAP_MS);

    // every song was lit: by its show or by the generic look
    const litSongs = packets.filter((p) => p.segments.some((s) => s.effect)).length;
    expect(litSongs).toBeGreaterThan(SET_MS / 100);

    // the strip ends dark: the last packet switches everything lit off
    const last = packets.at(-1)!.segments;
    expect(last.every((s) => !s.effect)).toBe(true);

    // the effect list is asked for a few times (the failed boot answers, the
    // generic look and the overlay setup), not on every tick
    expect(catalogAsks).toBeLessThanOrEqual(6);
    // the beat grid once per load of a song, not on every tick
    expect(Math.max(...gridReads.values())).toBeLessThanOrEqual(2);
    // regions are cached (re-read every 2 s per deck at most)
    expect(listReads).toBeLessThan((SET_MS / 2000) * 2 * 1.2);
  }, 180_000);
});
